import { Module } from '@nestjs/common';
import type { OfficeId } from '@nexlegtiq/shared-types';
import type { PinoLogger } from 'nestjs-pino';

import { CoreModule } from '../common/core/core.module';
import { QueueModule } from '../common/queue/queue.module';
import type { TenantRunner } from '../common/tenancy/tenant-runner';
import type { AppConfig } from '../config/app-config';
import { DatabaseModule } from '../database/database.module';
import type { PrismaService } from '../database/prisma.service';
import type { EmbeddingQueue } from '../modules/embeddings/embedding-queue';
import { EmbeddingsModule } from '../modules/embeddings/embeddings.module';

/** Just enough of the app for the backfill command: config, logging, the database and the queues. */
@Module({ imports: [CoreModule, DatabaseModule, QueueModule, EmbeddingsModule] })
export class BackfillEmbeddingsModule {}

export interface BackfillCounts {
  offices: number;
  documents: number;
  files: number;
}

interface Deps {
  readonly prisma: PrismaService;
  readonly tenant: TenantRunner;
  readonly queue: Pick<EmbeddingQueue, 'document' | 'file'>;
  readonly config: AppConfig;
  readonly logger: Pick<PinoLogger, 'info'>;
}

/**
 * Queues the embedding of existing data (D-271), office by office: every live READY document whose current version has
 * text but no chunks of the current model, and every live file without a profile vector of that model. The worker does
 * the work (and skips what is already done), so the command is resumable and safe to re-run: a second run after the
 * worker caught up queues nothing. Offices that switched AI off, or were purged, are left out.
 */
export async function backfillEmbeddings({
  prisma,
  tenant,
  queue,
  config,
  logger,
}: Deps): Promise<BackfillCounts> {
  const model = config.ai.embedding?.model;
  if (!model) throw new Error('AI_EMBEDDING_PROVIDER is none: nothing to backfill');
  // unscoped: the operator's list of offices to visit (D-271); each office's work runs in its own tenant context.
  const offices = await prisma.unscoped().office.findMany({
    where: { purgedAt: null, settings: { enableAi: true } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  const counts: BackfillCounts = { offices: 0, documents: 0, files: 0 };
  for (const { id: officeId } of offices) {
    const done = await tenant.run({ officeId: officeId as OfficeId }, () =>
      backfillOffice(prisma, queue, officeId, model),
    );
    logger.info({ officeId, ...done }, 'Embeddings queued');
    counts.offices += 1;
    counts.documents += done.documents;
    counts.files += done.files;
  }
  return counts;
}

async function backfillOffice(
  prisma: PrismaService,
  queue: Deps['queue'],
  officeId: string,
  model: string,
): Promise<Omit<BackfillCounts, 'offices'>> {
  const documents = await prisma.db.$queryRaw<{ id: string }[]>`
    SELECT d.id FROM documents d
    JOIN legal_files f ON f.id = d.file_id AND f.office_id = d.office_id AND f.deleted_at IS NULL
    WHERE d.office_id = ${officeId}::uuid AND d.deleted_at IS NULL AND d.status = 'READY'
      AND EXISTS (SELECT 1 FROM document_texts t
                  WHERE t.document_id = d.id AND t.version_number = d.current_version
                    AND btrim(t.text) <> '')
      AND NOT EXISTS (SELECT 1 FROM document_chunks c
                      WHERE c.document_id = d.id AND c.version_number = d.current_version AND c.model = ${model})
    ORDER BY d.id`;
  const files = await prisma.db.$queryRaw<{ id: string }[]>`
    SELECT f.id FROM legal_files f
    WHERE f.office_id = ${officeId}::uuid AND f.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM file_embeddings e WHERE e.file_id = f.id AND e.model = ${model})
    ORDER BY f.id`;
  for (const { id } of documents) await queue.document(id);
  for (const { id } of files) await queue.file(id);
  return { documents: documents.length, files: files.length };
}
