import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';

import { chunkText, MAX_CHUNKS } from './chunk-text';
import type { Span } from './chunk-text';
import { EMBED_JOB } from './embedding-queue';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import { Prisma } from '../../generated/prisma/client';
import { AiExecutor } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import type { RedactionContext } from '../ai/redaction';
import { fileRedactionContext } from '../ai-summaries/redaction-context';

const EmbedFieldsSchema = z.union([
  z.object({ documentId: z.uuid() }),
  z.object({ fileId: z.uuid() }),
]);

/** Texts per provider call: 64 chunks ≈ 51k tokens, far under OpenAI's 300k per request. */
const BATCH = 64;
/** The office switched AI off (AI-005) or its plan has none (AUTH-102): nothing to index, not a failure. */
const NOT_FOR_THIS_OFFICE = new Set(['AI-005', 'AUTH-102']);
/** Writing up to 500 chunks with their vectors takes longer than Prisma's 5 s default. */
const WRITE_TIMEOUT_MS = 60_000;

const PROFILE_SELECT = {
  title: true,
  description: true,
  type: { select: { nameAr: true, nameEn: true } },
  subType: { select: { nameAr: true, nameEn: true } },
  parties: { select: { partyType: true, roleLabel: true } },
} satisfies Prisma.LegalFileSelect;

type Profile = Prisma.LegalFileGetPayload<{ select: typeof PROFILE_SELECT }>;

/** What a file's profile vector is computed from (D-271): no party names — they are redacted anyway. */
export function profileText(file: Profile): string {
  const parties = file.parties
    .map(({ partyType, roleLabel }) => (roleLabel ? `${partyType} (${roleLabel})` : partyType))
    .sort();
  return [
    file.title,
    `${file.type.nameEn} / ${file.type.nameAr}`,
    file.subType && `${file.subType.nameEn} / ${file.subType.nameAr}`,
    file.description,
    parties.length > 0 && parties.join(', '),
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
}

const vectorLiteral = (vector: readonly number[]): string => `[${vector.join(',')}]`;

/**
 * Runs the `embed` job (D-271) in the job's office: a document's current version is cut into chunks
 * (`chunkText`), embedded and stored in place of its previous chunks; a file's profile (`profileText`) is embedded and
 * upserted. Work already done for the same version and model (or the same profile) is skipped, so re-runs and the
 * backfill are free; a deleted document or file loses its rows. Every write locks the live document or file first, so
 * a deletion committed meanwhile is never undone.
 */
@Injectable()
export class EmbeddingIndexer implements OnModuleInit {
  constructor(
    private readonly executor: AiExecutor,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly registry: AiJobRegistry,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  onModuleInit(): void {
    this.registry.registerSystem(EMBED_JOB, (data, signal) => this.run(data, signal));
  }

  async run(data: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const fields = EmbedFieldsSchema.parse(data);
    // Queued while embeddings were on, run after they were switched off for the deployment.
    const model = this.executor.embeddingModel;
    if (!model) return { skipped: 1 };
    try {
      return 'documentId' in fields
        ? await this.indexDocument(fields.documentId, model, signal)
        : await this.indexFile(fields.fileId, model, signal);
    } catch (error) {
      if (error instanceof AppException && NOT_FOR_THIS_OFFICE.has(error.code))
        return { skipped: 1 };
      throw error;
    }
  }

  private async indexDocument(documentId: string, model: string, signal: AbortSignal) {
    // A document of a deleted file is never indexed (D-271): its file's delete dropped its chunks.
    const document = await this.prisma.db.document.findFirst({
      where: { id: documentId, deletedAt: null, status: 'READY', file: { deletedAt: null } },
      select: { fileId: true, currentVersion: true },
    });
    const text = document
      ? await this.prisma.db.documentText.findFirst({
          where: { documentId, versionNumber: document.currentVersion },
          select: { text: true, updatedAt: true },
        })
      : null;
    const spans = text ? chunkText(text.text).slice(0, MAX_CHUNKS) : [];
    if (!document || !text || spans.length === 0) {
      const { count } = await this.prisma.db.documentChunk.deleteMany({ where: { documentId } });
      return { removed: count };
    }
    const { currentVersion: versionNumber, fileId } = document;
    // Done = every chunk of this version and model, written after the text was last (re)extracted.
    const done = await this.prisma.db.documentChunk.count({
      where: { documentId, versionNumber, model, createdAt: { gte: text.updatedAt } },
    });
    if (done === spans.length) return { skipped: 1 };
    const context = await fileRedactionContext(this.prisma.db, fileId);
    const vectors = await this.embedAll(
      spans.map(({ start, end }) => text.text.slice(start, end)),
      context,
      signal,
    );
    const stored = await this.uow.run(
      async (tx) => {
        if (!(await this.lockDocument(tx, { documentId, fileId, versionNumber }))) return false;
        await tx.documentChunk.deleteMany({ where: { documentId } });
        for (let i = 0; i < spans.length; i += BATCH) {
          await this.insertChunks(tx, { documentId, versionNumber, model }, spans, vectors, i);
        }
        return true;
      },
      { timeoutMs: WRITE_TIMEOUT_MS },
    );
    return stored ? { chunks: spans.length } : { superseded: 1 };
  }

  private async indexFile(fileId: string, model: string, signal: AbortSignal) {
    const file = await this.prisma.db.legalFile.findFirst({
      where: { id: fileId, deletedAt: null },
      select: PROFILE_SELECT,
    });
    if (!file) {
      const { count } = await this.prisma.db.fileEmbedding.deleteMany({ where: { fileId } });
      return { removed: count };
    }
    const text = profileText(file);
    const sourceHash = createHash('sha256').update(`${model}\n${text}`).digest('hex');
    const existing = await this.prisma.db.fileEmbedding.findFirst({
      where: { fileId },
      select: { sourceHash: true },
    });
    if (existing?.sourceHash === sourceHash) return { skipped: 1 };
    const context = await fileRedactionContext(this.prisma.db, fileId);
    const [vector] = await this.embedAll([text], context, signal);
    if (!vector) throw new Error('No vector for the file profile');
    const officeId = this.officeId();
    const stored = await this.uow.run(async (tx) => {
      const [live] = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM legal_files WHERE id = ${fileId}::uuid AND office_id = ${officeId}::uuid
          AND deleted_at IS NULL FOR UPDATE`;
      if (!live) return false;
      const row = await tx.fileEmbedding.upsert({
        where: { fileId_officeId: { fileId, officeId } },
        create: { officeId, fileId, model, sourceHash },
        update: { model, sourceHash },
        select: { id: true },
      });
      await tx.$executeRaw`
        UPDATE file_embeddings SET embedding = ${vectorLiteral(vector)}::vector
        WHERE id = ${row.id}::uuid AND office_id = ${officeId}::uuid`;
      return true;
    });
    return stored ? { files: 1 } : { superseded: 1 };
  }

  /** Embeds texts in batches, in order. */
  private async embedAll(
    texts: readonly string[],
    redactionContext: RedactionContext,
    signal: AbortSignal,
  ): Promise<(readonly number[])[]> {
    const vectors: (readonly number[])[] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const answer = await this.executor.embed({
        texts: texts.slice(i, i + BATCH),
        redactionContext,
        signal,
      });
      vectors.push(...answer.vectors);
    }
    // A provider answering fewer vectors than asked is broken now, not refusing: retried (AI-001).
    if (vectors.length !== texts.length) throw new AppException('AI-001', 'Missing embeddings');
    return vectors;
  }

  /**
   * The live document still at this version, in a live file — locked against a concurrent delete or new version of the
   * document, and (FOR SHARE) against the file's delete, so a delete committed meanwhile is never undone.
   */
  private async lockDocument(
    tx: ScopedTransaction,
    {
      documentId,
      fileId,
      versionNumber,
    }: { documentId: string; fileId: string; versionNumber: number },
  ) {
    const officeId = this.officeId();
    const [file] = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM legal_files WHERE id = ${fileId}::uuid AND office_id = ${officeId}::uuid
        AND deleted_at IS NULL FOR SHARE`;
    const [live] = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM documents WHERE id = ${documentId}::uuid AND office_id = ${officeId}::uuid
        AND file_id = ${fileId}::uuid AND deleted_at IS NULL AND current_version = ${versionNumber}
      FOR UPDATE`;
    return file !== undefined && live !== undefined;
  }

  /** One batch of chunks with their vectors, in one INSERT (ids are UUIDv7 like the schema default). */
  private async insertChunks(
    tx: ScopedTransaction,
    target: { documentId: string; versionNumber: number; model: string },
    spans: readonly Span[],
    vectors: readonly (readonly number[])[],
    from: number,
  ): Promise<void> {
    const officeId = this.officeId();
    const rows = spans.slice(from, from + BATCH).map(({ start, end }, offset) => {
      const index = from + offset;
      return Prisma.sql`(${uuidV7()}::uuid, ${officeId}::uuid, ${target.documentId}::uuid,
        ${target.versionNumber}, ${index}, ${start}, ${end}, ${target.model},
        ${vectorLiteral(vectors[index] ?? [])}::vector)`;
    });
    await tx.$executeRaw`
      INSERT INTO document_chunks
        (id, office_id, document_id, version_number, chunk_index, char_start, char_end, model, embedding)
      VALUES ${Prisma.join(rows)}`;
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of an embedding job');
    return officeId;
  }
}
