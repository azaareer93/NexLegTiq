import { EMBEDDING_DIMENSIONS, ProviderUnavailableError } from './ai-provider';
import { OpenAiEmbeddings } from './openai-embeddings.provider';

const vector = (n: number) => Array.from({ length: EMBEDDING_DIMENSIONS }, () => n);
const respond = (body: unknown) =>
  jest
    .spyOn(global, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
const provider = new OpenAiEmbeddings('sk-test', 'text-embedding-3-small', 5000);
const signal = new AbortController().signal;

afterEach(() => jest.restoreAllMocks());

describe('OpenAiEmbeddings', () => {
  it('asks for 1536 dimensions and returns the vectors in input order', async () => {
    const fetch = respond({
      data: [
        { index: 1, embedding: vector(2) },
        { index: 0, embedding: vector(1) },
      ],
      usage: { prompt_tokens: 12 },
    });
    const result = await provider.embed(['a', 'b'], signal);
    expect(result.inputTokens).toBe(12);
    expect(result.vectors.map((v) => v[0])).toEqual([1, 2]);
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'text-embedding-3-small',
      input: ['a', 'b'],
      dimensions: EMBEDDING_DIMENSIONS,
    });
  });

  it('treats a malformed answer as the provider being unavailable', async () => {
    respond({ data: [{ index: 0, embedding: [1, 2] }], usage: { prompt_tokens: 1 } });
    await expect(provider.embed(['a'], signal)).rejects.toBeInstanceOf(ProviderUnavailableError);
  });

  it('treats a missing vector as the provider being unavailable', async () => {
    respond({ data: [{ index: 0, embedding: vector(1) }], usage: { prompt_tokens: 1 } });
    await expect(provider.embed(['a', 'b'], signal)).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
  });
});
