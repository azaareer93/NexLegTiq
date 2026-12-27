import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { fileVisibleSql } from '../search/search.service';
import type { SearchCaller } from '../search/search.service';

const ROW = {
  id: true,
  fileNumber: true,
  title: true,
  fileType: true,
  type: { select: { nameAr: true, nameEn: true } },
  status: true,
  isConfidential: true,
  closingDate: true,
} satisfies Prisma.LegalFileSelect;

@Injectable()
export class SimilarCasesRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The files the caller may see nearest to `fileId`, by cosine similarity of the model's profile vectors (D-289). */
  nearest(
    fileId: string,
    { model, limit, caller }: { model: string; limit: number; caller: SearchCaller },
  ): Promise<{ id: string; score: number }[]> {
    // Ordered by the score, not by `<=>`: the HNSW index covers every office and stops after a number of rows, so it
    // could miss files of a small office. The exact distance over one office's visible files misses none.
    return this.prisma.db.$queryRaw<{ id: string; score: number }[]>`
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
  }

  read(ids: readonly string[], visible: Prisma.LegalFileWhereInput) {
    return this.prisma.db.legalFile.findMany({
      where: { AND: [{ id: { in: [...ids] } }, visible] },
      select: ROW,
    });
  }
}
