import { Injectable } from '@nestjs/common';
import type { SimilarCase, SimilarCasesQuery } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { SimilarCasesRepository } from './similar-cases.repository';
import type { RequestContext } from '../../common/context/request-context';
import { AiAccess } from '../ai/ai-access';
import { AiExecutor } from '../ai/ai-executor';
import { CaseAccessService } from '../legal-files/case-access.service';
import { inOrder } from '../search/search.service';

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
    private readonly repository: SimilarCasesRepository,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async list(fileId: string, { limit }: SimilarCasesQuery): Promise<SimilarCase[]> {
    await this.access.assertOfficeAllows();
    await this.files.assertFileAccess(fileId, 'read');
    const model = this.executor.embeddingModel;
    if (!model) return [];
    const caller = this.caller();
    const found = await this.repository.nearest(fileId, { model, limit, caller });
    const ids = found.map((hit) => hit.id);
    const scores = new Map(found.map((hit) => [hit.id, hit.score]));
    // Read through the access rules again, as search does (D-167): the list can only shrink, never leak.
    const rows = await this.repository.read(ids, this.files.visibleWhere());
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
