import { Injectable } from '@nestjs/common';
import type { SimilarCase, SimilarCasesQuery } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import type { RequestContext } from '../../common/context/request-context';
import { PrismaService } from '../../database/prisma.service';
import { AiAccess } from '../ai/ai-access';
import { AiExecutor } from '../ai/ai-executor';
import { CaseAccessService } from '../legal-files/case-access.service';
import { fileVisibleSql, inOrder } from '../search/search.service';

/**
 * The office's files closest to one of its files (D-289), by cosine similarity of their stored profile vectors (D-271):
 * nothing is sent to a provider here. No embeddings, or none of the current model for this file yet → an empty list.
 */
@Injectable()
export class SimilarCasesService {
  constructor(
    private readonly access: AiAccess,
    private readonly executor: AiExecutor,
    private readonly files: CaseAccessService,
    private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async list(fileId: string, { limit }: SimilarCasesQuery): Promise<SimilarCase[]> {
    await this.access.assertOfficeAllows();
    await this.files.assertFileAccess(fileId, 'read');
    const model = this.executor.embeddingModel;
    if (!model) return [];
    const caller = this.caller();
    // Ordered by the score, not by `<=>`: the HNSW index covers every office and stops after a number of rows, so it
    // could miss files of a small office. The exact distance over one office's visible files misses none.
    const found = await this.prisma.db.$queryRaw<{ id: string; score: number }[]>`
      WITH source AS MATERIALIZED (
        SELECT embedding FROM file_embeddings
        WHERE file_id = ${fileId}::uuid AND office_id = ${caller.officeId}::uuid AND model = ${model}
      )
      SELECT f.id::text AS id, (1 - (e.embedding <=> source.embedding))::float8 AS score
      FROM source
      CROSS JOIN legal_files f
      JOIN file_embeddings e ON e.file_id = f.id AND e.office_id = f.office_id
      WHERE f.office_id = ${caller.officeId}::uuid AND f.id <> ${fileId}::uuid
        AND e.model = ${model} AND e.embedding IS NOT NULL AND source.embedding IS NOT NULL
        AND ${fileVisibleSql('f', caller)}
      ORDER BY score DESC, f.id
      LIMIT ${limit}`;
    const ids = found.map((hit) => hit.id);
    const scores = new Map(found.map((hit) => [hit.id, hit.score]));
    // Read through the access rules again, as search does (D-167): the list can only shrink, never leak.
    const rows = await this.prisma.db.legalFile.findMany({
      where: { AND: [{ id: { in: ids } }, this.files.visibleWhere()] },
      select: {
        id: true,
        fileNumber: true,
        title: true,
        fileType: true,
        type: { select: { nameAr: true, nameEn: true } },
        status: true,
        isConfidential: true,
        closingDate: true,
      },
    });
    return inOrder(ids, rows).map(({ type, closingDate, ...file }) => ({
      ...file,
      fileTypeName: type,
      closingDate: closingDate && closingDate.toISOString().slice(0, 10),
      // Opposite vectors are below 0 and rounding can pass 1.
      score: Math.min(1, Math.max(0, scores.get(file.id) ?? 0)),
    }));
  }

  private caller() {
    const officeId = this.cls.get('officeId');
    const userId = this.cls.get('userId');
    const role = this.cls.get('role');
    const permissions = this.cls.get('permissions');
    if (!officeId || !userId || !role || !permissions) {
      throw new Error('No office caller in the request context');
    }
    return { officeId, userId, role, permissions };
  }
}
