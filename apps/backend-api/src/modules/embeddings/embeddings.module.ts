import { Module } from '@nestjs/common';

import { EmbeddingQueue } from './embedding-queue';

/**
 * Embeddings foundation (D-271): feature modules queue work through `EmbeddingQueue`; the worker module provides
 * `EmbeddingIndexer`, which registers the `embed` handler of the `ai` queue, so only the worker runs it.
 */
@Module({
  providers: [EmbeddingQueue],
  exports: [EmbeddingQueue],
})
export class EmbeddingsModule {}
