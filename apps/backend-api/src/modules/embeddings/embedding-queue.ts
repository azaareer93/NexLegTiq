import { Injectable } from '@nestjs/common';

import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { AppConfig } from '../../config/app-config';

/** The `ai` job that (re)computes embeddings (D-271): `{documentId}` or `{fileId}`. */
export const EMBED_JOB = 'embed';
/** Changes within this window share one job; it runs after it and reads the data as it is then. */
export const EMBED_DEBOUNCE_MS = 30_000;

/**
 * Queues embedding work (D-271) — call it after the commit (`afterCommit`). Nothing is queued while embeddings are off
 * for the deployment; the office's own switch (`enableAi`) and plan are checked when the job runs.
 */
@Injectable()
export class EmbeddingQueue {
  constructor(
    private readonly queues: QueueProducer,
    private readonly config: AppConfig,
  ) {}

  /** A document's current version got its text: index its chunks. */
  document(documentId: string): Promise<void> {
    return this.enqueue({ documentId }, `embed-document-${documentId}`);
  }

  /** A file was created, or its title, description, type or parties changed: recompute its profile. */
  file(fileId: string): Promise<void> {
    return this.enqueue({ fileId }, `embed-file-${fileId}`);
  }

  private async enqueue(fields: { documentId: string } | { fileId: string }, id: string) {
    if (!this.config.ai.embedding) return;
    await this.queues.enqueue(QUEUE.AI, EMBED_JOB, fields, {
      delay: EMBED_DEBOUNCE_MS,
      dedupe: { id, ttlMs: EMBED_DEBOUNCE_MS },
    });
  }
}
