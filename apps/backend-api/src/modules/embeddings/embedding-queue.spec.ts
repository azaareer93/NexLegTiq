import { EMBED_DEBOUNCE_MS, EMBED_JOB, EmbeddingQueue } from './embedding-queue';
import type { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import type { AppConfig } from '../../config/app-config';

const setup = (embedding: unknown) => {
  const enqueue = jest.fn().mockResolvedValue(undefined);
  const queue = new EmbeddingQueue(
    { enqueue } as unknown as QueueProducer,
    { ai: { embedding } } as unknown as AppConfig,
  );
  return { queue, enqueue };
};

describe('EmbeddingQueue', () => {
  it('queues a debounced job per document and per file', async () => {
    const { queue, enqueue } = setup({ provider: 'openai' });
    await queue.document('d1');
    await queue.file('f1');
    expect(enqueue).toHaveBeenNthCalledWith(
      1,
      QUEUE.AI,
      EMBED_JOB,
      { documentId: 'd1' },
      {
        delay: EMBED_DEBOUNCE_MS,
        dedupe: { id: 'embed-document-d1', ttlMs: EMBED_DEBOUNCE_MS },
      },
    );
    expect(enqueue).toHaveBeenNthCalledWith(
      2,
      QUEUE.AI,
      EMBED_JOB,
      { fileId: 'f1' },
      {
        delay: EMBED_DEBOUNCE_MS,
        dedupe: { id: 'embed-file-f1', ttlMs: EMBED_DEBOUNCE_MS },
      },
    );
  });

  it('queues nothing while embeddings are off for the deployment', async () => {
    const { queue, enqueue } = setup(undefined);
    await queue.document('d1');
    await queue.file('f1');
    expect(enqueue).not.toHaveBeenCalled();
  });
});
