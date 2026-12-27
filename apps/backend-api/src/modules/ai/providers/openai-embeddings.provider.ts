import { z } from 'zod';

import { EMBEDDING_DIMENSIONS, ProviderUnavailableError } from './ai-provider';
import type { EmbeddingProvider, Embeddings } from './ai-provider';
import { postJson } from './http-provider';

const URL = 'https://api.openai.com/v1/embeddings';

const ResponseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int(),
      embedding: z.array(z.number()).length(EMBEDDING_DIMENSIONS),
    }),
  ),
  usage: z.object({ prompt_tokens: z.number() }),
});

/** OpenAI embeddings (D-271), asked for 1536 dimensions whatever the model's default. */
export class OpenAiEmbeddings implements EmbeddingProvider {
  readonly name = 'openai';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    private readonly timeoutMs: number,
  ) {}

  async embed(texts: readonly string[], signal: AbortSignal): Promise<Embeddings> {
    const raw = await postJson(this.name, URL, {
      headers: { authorization: `Bearer ${this.apiKey}` },
      body: { model: this.model, input: texts, dimensions: EMBEDDING_DIMENSIONS },
      signal,
      timeoutMs: this.timeoutMs,
    });
    const parsed = ResponseSchema.safeParse(raw);
    if (!parsed.success || parsed.data.data.length !== texts.length) {
      throw new ProviderUnavailableError(this.name, 'server-error');
    }
    const vectors = [...parsed.data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    return { vectors, inputTokens: parsed.data.usage.prompt_tokens };
  }
}
