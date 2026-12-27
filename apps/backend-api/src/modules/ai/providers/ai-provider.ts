/** What every provider is asked (D-130): a system prompt, the (redacted) user text and the JSON shape of the answer. */
export interface AiRequest {
  /** The feature asking, e.g. `document-summary` (the fake provider answers per feature). */
  readonly feature: string;
  readonly system: string;
  readonly user: string;
  /**
   * A separate follow-up message from us (the repair instruction), never appended to the user text: a document cannot
   * forge it.
   */
  readonly followUp?: string;
  /** JSON Schema of the expected answer (Zod's `toJSONSchema`, without `$schema`). */
  readonly jsonSchema: Record<string, unknown>;
  readonly maxOutputTokens: number;
  readonly temperature: number;
  readonly signal: AbortSignal;
  /**
   * Answer from a web search (legal research, D-256): only the research provider takes it. `domains` limits the
   * search to those sites; empty = the open web.
   */
  readonly webSearch?: { readonly domains: readonly string[] };
}

/** A web page the answer is grounded in, as the provider found it (never written by the model). */
export interface AiSource {
  readonly url: string;
  readonly title: string;
  readonly date?: string;
}

export interface AiCompletion {
  /** The raw answer, expected to be JSON. */
  readonly text: string;
  /** The model that answered, as the provider names it (may be a dated snapshot). */
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The pages a web-search answer cites (D-256). */
  readonly sources?: readonly AiSource[];
  /**
   * The provider's own price of the call in USD (search included), when it reports one, as a decimal string
   * (never a float, D-017); else the token prices.
   */
  readonly costUsd?: string;
}

export type ProviderName = 'openai' | 'gemini' | 'perplexity' | 'google-speech' | 'fake';

export interface AiProvider {
  readonly name: ProviderName;
  /** The configured model name — the key of `AI_MODEL_PRICES`. */
  readonly model: string;
  complete(request: AiRequest): Promise<AiCompletion>;
}

/** Every stored vector has this many dimensions (`vector(1536)`, D-271). */
export const EMBEDDING_DIMENSIONS = 1536;

export interface Embeddings {
  /** One vector per input text, in input order. */
  readonly vectors: readonly (readonly number[])[];
  readonly inputTokens: number;
}

/** Turns texts into vectors (D-271); one model per deployment, no fallback (vectors of two models are not comparable). */
export interface EmbeddingProvider {
  readonly name: ProviderName;
  /** The configured model name, stored with every vector and the key of `AI_MODEL_PRICES`. */
  readonly model: string;
  embed(texts: readonly string[], signal: AbortSignal): Promise<Embeddings>;
}

/** Why a provider could not answer now; only these are worth the fallback (ai-ocr.md: timeout, 5xx, 429). */
export type UnavailableReason = 'timeout' | 'rate-limited' | 'server-error' | 'network';

/** The provider could not answer now: try the fallback, count it in the circuit breaker. */
export class ProviderUnavailableError extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly reason: UnavailableReason,
    readonly status?: number,
  ) {
    super(`${provider} unavailable: ${reason}${status ? ` (${status})` : ''}`);
    this.name = 'ProviderUnavailableError';
  }
}

/**
 * The provider refused the request itself (bad key, bad request, input too long, content blocked by its safety
 * filters): another provider would refuse it too or answer differently, so no fallback and no breaker count — one office's
 * document must not switch a provider off for everyone. `tooLarge` maps to AI-003, anything else to AI-001. Never
 * carries the provider's message (it may quote the input).
 */
export class ProviderRequestError extends Error {
  constructor(
    readonly provider: ProviderName,
    readonly status: number,
    readonly tooLarge: boolean,
  ) {
    super(`${provider} refused the request (${status})`);
    this.name = 'ProviderRequestError';
  }
}

/** Zod's JSON Schema carries `$schema`, which providers' schema dialects do not all accept. */
export function providerSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = schema;
  return rest;
}
