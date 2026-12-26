import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { MAX_FILE_CLAIMS } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { EVIDENCE_FEATURE, EVIDENCE_JOB, EvidenceFieldsSchema } from './evidence-job';
import { toSuggestions } from './evidence-output';
import type { ClaimRef, DocumentRef, NewSuggestion } from './evidence-output';
import { EvidencePassages } from './evidence-passages';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { AiAccess } from '../ai/ai-access';
import { AiExecutor, BaseAiService } from '../ai/ai-executor';
import type { AiResult } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import type { AiJobContext } from '../ai/ai-job-registry';
import {
  EVIDENCE_SUGGESTIONS_V1,
  EvidenceOutputSchema,
} from '../ai/prompts/evidence-suggestions.v1';
import type { EvidenceOutput } from '../ai/prompts/evidence-suggestions.v1';
import { fileRedactionContext } from '../ai-summaries/redaction-context';

/** Claims answered in one call: their suggestions fit the model's output limit (D-281). */
const CLAIMS_PER_CALL = 5;
/** Two rounds of four calls at most (30 claims), inside the job's time like a long summary (D-148). */
const PARALLEL_CALLS = 4;

type AskedClaim = ClaimRef & { readonly kind: string; readonly text: string };

interface StoredRun {
  readonly fileId: string;
  readonly language: 'AR' | 'EN';
  readonly claims: readonly AskedClaim[];
  readonly seesConfidential: boolean;
  /** A confidential document was read. */
  readonly isConfidential: boolean;
  readonly context: AiJobContext;
}

const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

/**
 * Runs the `evidence-suggestions` job (D-281) in the job's office: the file's claims and the documents listed in the job
 * (those its creator could see), each with its newest summary of the current version and its passages
 * (`EvidencePassages`), go to the model five claims at a time (the suggestions of 30 claims do not fit one answer), as one
 * operation of the quota: feature `EVIDENCE`, the first call counts, the others are `partial` (D-148), each cached per
 * job so a retry does not pay twice. Only supports whose excerpt is found in the document survive (`toSuggestions`).
 * The file's PROPOSED rows its creator could see are then replaced; decided ones stay, and a claim–document pair already
 * decided is not proposed again.
 */
@Injectable()
export class EvidenceSuggester extends BaseAiService implements OnModuleInit {
  constructor(
    executor: AiExecutor,
    private readonly access: AiAccess,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly registry: AiJobRegistry,
    private readonly passages: EvidencePassages,
    private readonly cls: ClsService<RequestContext>,
  ) {
    super(executor);
  }

  onModuleInit(): void {
    this.registry.register(EVIDENCE_JOB, (data, context) => this.run(data, context));
  }

  async run(
    data: Record<string, unknown>,
    context: AiJobContext,
  ): Promise<Record<string, unknown>> {
    const { fileId, language, documentIds, seesConfidential } = EvidenceFieldsSchema.parse(data);
    const db = this.prisma.db;
    const file = await db.legalFile.findFirst({
      where: { id: fileId, deletedAt: null },
      select: { id: true },
    });
    if (!file) throw new ResourceNotFoundException();
    const claims = await db.fileClaim.findMany({
      where: { fileId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_FILE_CLAIMS,
      select: { id: true, kind: true, text: true },
    });
    if (claims.length === 0) return { suggestions: 0 };
    const documents = await this.readable(fileId, documentIds);
    if (documents.length === 0) {
      throw new BusinessRuleException('BIZ-020', 'No document of the file has text to read');
    }
    const asked = claims.map((claim, i) => ({ ...claim, ref: `C${i + 1}` }));
    const read = documents.map((doc, i) => ({ ...doc, ref: `D${i + 1}` }));
    const answers = await this.ask(fileId, language, asked, read, context);
    const output = { claims: answers.flatMap((answer) => answer.value.claims) };
    const { suggestions, dropped } = toSuggestions(output, asked, read);
    const stored = await this.store(suggestions, answers[0], {
      fileId,
      language,
      seesConfidential,
      claims: asked,
      isConfidential: documents.some((doc) => doc.isConfidential),
      context,
    });
    return { suggestions: stored, dropped };
  }

  /** The listed documents still live and READY in the file, with their current version's text (non-blank). */
  private async readable(fileId: string, ids: readonly string[]) {
    const db = this.prisma.db;
    const documents = await db.document.findMany({
      where: { id: { in: [...ids] }, fileId, deletedAt: null, status: 'READY' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true, currentVersion: true, isConfidential: true },
    });
    if (documents.length === 0) return [];
    const texts = await db.documentText.findMany({
      where: { OR: documents.map((d) => ({ documentId: d.id, versionNumber: d.currentVersion })) },
      select: { documentId: true, text: true },
    });
    const textOf = new Map(texts.map((t) => [t.documentId, t.text]));
    return documents.flatMap(({ currentVersion: versionNumber, ...d }) => {
      const text = textOf.get(d.id) ?? '';
      return text.trim() ? [{ ...d, versionNumber, text }] : [];
    });
  }

  /** One answer per `CLAIMS_PER_CALL` claims, every call with the same documents. */
  private async ask(
    fileId: string,
    language: 'AR' | 'EN',
    claims: readonly AskedClaim[],
    documents: readonly (DocumentRef & { name: string })[],
    { aiJobId, userId, signal }: AiJobContext,
  ): Promise<AiResult<EvidenceOutput>[]> {
    const redactionContext = await fileRedactionContext(this.prisma.db, fileId);
    const groups = chunk(claims, CLAIMS_PER_CALL);
    // Checked once for the whole request: only the first call counts, so the others cannot be refused one by one.
    if (groups.length > 1) await this.access.assertQuota(EVIDENCE_FEATURE);
    const summaryOf = await this.summaries(documents);
    const passages = await this.passages.select(
      documents,
      claims.map((c) => c.text),
      redactionContext,
      signal,
    );
    const material = documents.map((d) => ({
      ref: d.ref,
      name: d.name,
      summary: summaryOf.get(d.id) ?? null,
      passages: passages.get(d.id) ?? [],
    }));
    const call = (group: readonly AskedClaim[], index: number) => {
      const prompt = EVIDENCE_SUGGESTIONS_V1.build(language === 'EN' ? 'en' : 'ar', {
        claims: group.map(({ ref, kind, text }) => ({ ref, kind, text })),
        documents: material,
      });
      // The answer speaks of C1 and D1: a retry may reuse it only while they are still the same rows and texts.
      const asked = [group.map((c) => c.id), documents.map((d) => d.id), prompt.user];
      return this.execute({
        feature: EVIDENCE_FEATURE,
        prompt,
        schema: EvidenceOutputSchema,
        redactionContext,
        // Only a retry of this job finds it.
        cacheKey: [
          `job-${aiJobId}`,
          createHash('sha256').update(JSON.stringify(asked)).digest('hex'),
        ],
        partial: index > 0,
        userId,
        signal,
      });
    };
    const answers: AiResult<EvidenceOutput>[] = [];
    for (const [round, batch] of chunk(groups, PARALLEL_CALLS).entries()) {
      answers.push(
        ...(await Promise.all(batch.map((group, i) => call(group, round * PARALLEL_CALLS + i)))),
      );
    }
    return answers;
  }

  /** The newest summary of each document's version read, in any language. */
  private async summaries(documents: readonly DocumentRef[]): Promise<Map<string, string>> {
    const rows = await this.prisma.db.aiSummary.findMany({
      where: {
        sourceType: 'DOCUMENT',
        OR: documents.map((d) => ({ sourceId: d.id, versionNumber: d.versionNumber })),
      },
      orderBy: [{ regeneration: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['sourceId'],
      select: { sourceId: true, summary: true },
    });
    return new Map(rows.map((row) => [row.sourceId, row.summary]));
  }

  /**
   * Replaces the PROPOSED rows the job's creator could see (others' confidential ones stay). Skipped: claims deleted or
   * reworded meanwhile, and pairs and missing items already decided.
   */
  private store(
    suggestions: readonly NewSuggestion[],
    answer: AiResult<EvidenceOutput> | undefined,
    run: StoredRun,
  ): Promise<number> {
    const officeId = this.cls.get('officeId');
    if (!officeId || !answer) throw new Error('No office or answer for evidence suggestions');
    const { fileId, language, claims, seesConfidential, isConfidential } = run;
    const { aiJobId, userId } = run.context;
    const { provider, model, promptVersion } = answer;
    return this.uow.run(async (tx) => {
      // Serialises runs on one file, and waits for claim writes and decisions, which lock it too.
      const [live] = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM legal_files WHERE id = ${fileId}::uuid AND office_id = ${officeId}::uuid
          AND deleted_at IS NULL FOR NO KEY UPDATE`;
      if (!live) return 0;
      const now = await tx.fileClaim.findMany({
        where: { fileId },
        select: { id: true, text: true },
      });
      const textOf = new Map(now.map((claim) => [claim.id, claim.text]));
      const current = new Set(claims.filter((c) => textOf.get(c.id) === c.text).map((c) => c.id));
      const decisions = await tx.evidenceSuggestion.findMany({
        where: { fileId, status: { not: 'PROPOSED' } },
        select: { claimId: true, documentId: true, rationale: true },
      });
      const decided = new Set(
        decisions.map((row) => `${row.claimId}:${row.documentId ?? row.rationale}`),
      );
      await tx.evidenceSuggestion.deleteMany({
        where: {
          fileId,
          status: 'PROPOSED',
          // A claim added or reworded meanwhile may already have a newer run's proposals.
          claimId: { in: [...current] },
          ...(seesConfidential ? {} : { OR: [{ isConfidential: false }, { createdById: userId }] }),
        },
      });
      const rows = suggestions.filter(
        (s) =>
          current.has(s.claimId) &&
          !decided.has(`${s.claimId}:${s.kind === 'SUPPORT' ? s.documentId : s.rationale}`),
      );
      await tx.evidenceSuggestion.createMany({
        data: rows.map((s) => ({
          ...s,
          officeId,
          fileId,
          language,
          isConfidential,
          provider,
          model,
          promptVersion,
          aiJobId,
          createdById: userId,
        })),
      });
      return rows.length;
    });
  }
}
