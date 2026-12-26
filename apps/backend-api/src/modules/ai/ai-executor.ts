import { Inject, Injectable } from '@nestjs/common';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { Decimal } from 'decimal.js';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';

import { AiAccess } from './ai-access';
import { check, repairInstruction } from './ai-answer';
import { AiCache } from './ai-cache';
import { AiFinalException, AiProviders } from './ai-providers';
import type { ProviderAnswer } from './ai-providers';
import { AiUsageRecorder } from './ai-usage';
import type { AiSource } from './providers/ai-provider';
import { AI_REDACTOR, restoreDeep } from './redaction';
import type { AiRedactor, RedactionContext } from './redaction';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import { AppConfig } from '../../config/app-config';

/**
 * A versioned prompt (ai-ocr.md): `version` is stored with the output and part of the cache key. `system` comes from a
 * prompt file; case data belongs in `user` (both are redacted, but only `user` is meant to carry it).
 */
export interface AiPrompt {
  readonly version: string;
  readonly system: string;
  readonly user: string;
}

export interface ExecuteOptions<T> {
  /** Feature name for usage, the cache key and the fake provider, e.g. `document-summary`. */
  readonly feature: string;
  readonly prompt: AiPrompt;
  readonly schema: z.ZodType<T>;
  readonly redactionContext: RedactionContext;
  /**
   * Office-scoped cache key parts (`[A-Za-z0-9._-]`), e.g. the document id and version; the feature and prompt version
   * are added. None → no cache. The cache is per office: the caller has checked access to the source first.
   */
  readonly cacheKey?: readonly string[];
  readonly ttlSeconds?: number;
  /** Who asked; null for work the system started. */
  readonly userId?: string | null;
  readonly signal?: AbortSignal;
  /**
   * A map step of a larger request (D-148): the caller checked the quota once for the whole request; this call is
   * recorded (it is paid) but not counted, so one summary of a long document costs the office one operation.
   */
  readonly partial?: boolean;
  /** Answer from a web search, limited to these domains (empty = open web): the research provider only (D-256). */
  readonly webSearch?: { readonly domains: readonly string[] };
}

export interface AiResult<T> {
  readonly value: T;
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly cached: boolean;
  /** The pages a web-search answer is grounded in, from the provider (D-256); empty otherwise. */
  readonly sources: readonly AiSource[];
}

/** The usage feature of embedding calls (D-271). */
export const EMBEDDING_FEATURE = 'EMBEDDING';

export interface EmbedOptions {
  readonly texts: readonly string[];
  readonly redactionContext: RedactionContext;
  readonly signal?: AbortSignal;
}

/** Longest user text sent at once; longer documents are chunked by the feature (map-reduce), else AI-003. */
export const MAX_INPUT_CHARS = 400_000;

/**
 * Time for one `execute`, all attempts included (primary, fallback, repair): inside the `ai` queue's 330 s job timeout
 * (D-084), so the job is never cut off in the middle of a provider call.
 */
export const EXECUTE_DEADLINE_MS = 100_000;

type Cached<T> = Omit<AiResult<T>, 'cached'>;

/**
 * The one way to call an LLM (ai-ocr.md, D-130): enablement (AI-001/005, AUTH-102) → cache → quota (AUTH-103) → PII
 * redaction → provider with fallback → JSON parse + Zod validation (one repair, then AI-004) → re-hydration → usage row
 * → cache. Fails closed: a provider that sends text out runs only with a redactor that really redacts (D-057).
 */
@Injectable()
export class AiExecutor {
  constructor(
    private readonly access: AiAccess,
    private readonly providers: AiProviders,
    private readonly cache: AiCache,
    private readonly usage: AiUsageRecorder,
    private readonly config: AppConfig,
    private readonly cls: ClsService<RequestContext>,
    @Inject(AI_REDACTOR) private readonly redactor: AiRedactor,
  ) {}

  async execute<T>(options: ExecuteOptions<T>): Promise<AiResult<T>> {
    const officeId = this.officeId();
    await this.access.assertEnabled({
      research: options.webSearch !== undefined,
      feature: options.feature,
    });
    const key = options.cacheKey && [options.feature, ...options.cacheKey, options.prompt.version];
    const hit = key ? await this.fromCache(officeId, key, options) : null;
    if (hit) return hit;
    if (!options.partial) await this.access.assertQuota(options.feature);
    const result = await this.call(options);
    if (key) {
      const ttl = options.ttlSeconds ?? this.config.ai.cacheTtlSeconds;
      await this.cache.set(officeId, key, result, ttl);
    }
    return { ...result, cached: false };
  }

  /** A cached answer still valid for the schema; recorded as a free (cached) use. */
  private async fromCache<T>(
    officeId: OfficeId,
    key: readonly string[],
    options: ExecuteOptions<T>,
  ): Promise<AiResult<T> | null> {
    // Entries cached before D-256 have no `sources`.
    const hit = await this.cache.get<
      Partial<Pick<Cached<T>, 'sources'>> & Omit<Cached<T>, 'sources'>
    >(officeId, key);
    const value = hit ? options.schema.safeParse(hit.value) : null;
    if (!hit || !value?.success) return null;
    await this.usage.record({
      feature: options.feature,
      provider: hit.provider,
      model: hit.model,
      inputTokens: 0,
      outputTokens: 0,
      durationMs: 0,
      cached: true,
      costUsd: '0',
      userId: options.userId ?? null,
    });
    return { ...hit, sources: hit.sources ?? [], value: value.data, cached: true };
  }

  /**
   * Vectors of texts (D-271), in order: enablement (AI-001/005, AUTH-102) → PII redaction with the same redactor (fail
   * closed) → the embedding provider → one usage row (`EMBEDDING`, `partial`: paid and priced, never counted — indexing
   * is not an operation the office asked for). No cache: each text is embedded once and stored by the caller.
   */
  async embed(
    options: EmbedOptions,
  ): Promise<{ vectors: readonly (readonly number[])[]; model: string }> {
    await this.access.assertEnabled({ embedding: true });
    this.assertRedactor();
    const redacted = this.redactor.redact(options.texts, options.redactionContext);
    const deadline = AbortSignal.timeout(EXECUTE_DEADLINE_MS);
    const started = Date.now();
    const answer = await this.providers.embed(
      redacted.texts,
      options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
    );
    await this.usage.record({
      feature: EMBEDDING_FEATURE,
      provider: answer.provider,
      model: answer.model,
      inputTokens: answer.inputTokens,
      outputTokens: 0,
      durationMs: Date.now() - started,
      cached: false,
      partial: true,
      costUsd: this.usage.cost(answer.model, answer.inputTokens, 0).toFixed(6),
      redactionStats: redacted.stats,
      userId: null,
    });
    return { vectors: answer.vectors, model: answer.model };
  }

  /** The embedding model stored vectors must carry to be current; null when embeddings are off. */
  get embeddingModel(): string | null {
    return this.providers.embeddingModel;
  }

  private assertRedactor(): void {
    if (this.providers.sendsOut && !this.redactor.redactsPii) {
      throw new AiFinalException(
        'AI-001',
        'AI providers are blocked until the PII redactor is installed',
      );
    }
  }

  /**
   * Redact → provider (with one repair) → re-hydrate → validate. Every answer received is recorded, also when a later
   * call fails: the calls were paid for.
   */
  private async call<T>(options: ExecuteOptions<T>): Promise<Cached<T>> {
    this.assertRedactor();
    if (options.prompt.user.length > MAX_INPUT_CHARS) {
      throw new AiFinalException('AI-003', 'Input too large for the AI model');
    }
    // One redaction for both texts: a placeholder means the same person in the system prompt and the user text.
    const redacted = this.redactor.redact(
      [options.prompt.system, options.prompt.user],
      options.redactionContext,
    );
    const [system = '', user = ''] = redacted.texts;
    const stats = redacted.stats;
    const answers: ProviderAnswer[] = [];
    const started = Date.now();
    let restored: ReturnType<typeof options.schema.safeParse> | null = null;
    try {
      const value = await this.ask(options, system, user, answers);
      restored = options.schema.safeParse(restoreDeep(value, redacted.restore));
    } finally {
      // Paid answers are always recorded; only a valid one uses the office's quota (D-144).
      await this.record(options, answers, Date.now() - started, stats, restored?.success === true);
    }
    const last = answers[answers.length - 1];
    if (!restored?.success || !last) {
      throw new AiFinalException('AI-004', 'AI output did not match the schema');
    }
    return {
      value: restored.data,
      provider: last.provider,
      model: last.model,
      promptVersion: options.prompt.version,
      sources: last.sources,
    };
  }

  /** One call, and one repair call (a separate message) when the answer is not valid JSON for the schema. */
  private async ask<T>(
    options: ExecuteOptions<T>,
    system: string,
    user: string,
    answers: ProviderAnswer[],
  ): Promise<unknown> {
    const deadline = AbortSignal.timeout(EXECUTE_DEADLINE_MS);
    const request = {
      feature: options.feature,
      system,
      user,
      jsonSchema: z.toJSONSchema(options.schema, { io: 'input', unrepresentable: 'any' }),
      maxOutputTokens: this.config.ai.maxOutputTokens,
      temperature: this.config.ai.temperature,
      signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
      ...(options.webSearch && { webSearch: options.webSearch }),
    };
    try {
      const first = await this.providers.complete(request);
      answers.push(first);
      const checked = check(first.text, options.schema);
      if (checked.ok) return checked.value;
      const repair = await this.providers.complete({
        ...request,
        followUp: repairInstruction(checked.problem),
      });
      answers.push(repair);
      const repaired = check(repair.text, options.schema);
      return repaired.ok ? repaired.value : null;
    } catch (error) {
      // Our own deadline, not the caller's signal: the providers were too slow this time.
      if (deadline.aborted && !options.signal?.aborted) {
        throw new AppException('AI-001', 'AI providers did not answer in time');
      }
      throw error;
    }
  }

  private async record<T>(
    options: ExecuteOptions<T>,
    answers: readonly ProviderAnswer[],
    durationMs: number,
    redactionStats: Readonly<Record<string, number>>,
    succeeded: boolean,
  ): Promise<void> {
    const last = answers[answers.length - 1];
    if (!last) return;
    await this.usage.record({
      succeeded,
      partial: options.partial === true,
      feature: options.feature,
      provider: last.provider,
      model: last.model,
      inputTokens: answers.reduce((sum, answer) => sum + answer.inputTokens, 0),
      outputTokens: answers.reduce((sum, answer) => sum + answer.outputTokens, 0),
      durationMs,
      cached: false,
      // Each call at its own provider's price (a repair may come from the fallback).
      costUsd: answers
        .reduce(
          (sum, answer) =>
            sum.plus(
              answer.costUsd !== undefined
                ? new Decimal(answer.costUsd)
                : this.usage.cost(answer.priceModel, answer.inputTokens, answer.outputTokens),
            ),
          new Decimal(0),
        )
        .toFixed(6),
      redactionStats,
      userId: options.userId ?? null,
    });
  }

  private officeId(): OfficeId {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of an AI call');
    return officeId;
  }
}

/**
 * Base class of AI features (`.claude/skills/ai-feature`): a feature service extends it and calls `this.execute(…)`
 * with its prompt, schema and redaction context.
 */
export abstract class BaseAiService {
  constructor(private readonly executor: AiExecutor) {}

  protected execute<T>(options: ExecuteOptions<T>): Promise<AiResult<T>> {
    return this.executor.execute(options);
  }
}
