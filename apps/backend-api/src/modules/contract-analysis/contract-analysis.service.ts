import { Injectable } from '@nestjs/common';
import { ContractAnalysisSchema } from '@nexlegtiq/shared-contracts';
import type {
  AiJobAccepted,
  ContractAnalysis,
  CreateContractAnalysisRequest,
} from '@nexlegtiq/shared-contracts';

import {
  ANALYZE_CONTRACT_JOB,
  CONTRACT_ANALYSIS_FEATURE,
  contractAnalysisDedupeKey,
} from './contract-analysis-job';
import { AuditService } from '../../common/audit/audit.service';
import { AppException, BusinessRuleException } from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { AiAccess } from '../ai/ai-access';
import { AiJobs } from '../ai/ai-jobs';
import { CONTRACT_ANALYSIS_V1 } from '../ai/prompts/contract-analysis.v1';
import { DocumentAccessService } from '../documents/document-access.service';

const SELECT = {
  id: true,
  documentId: true,
  fileId: true,
  versionNumber: true,
  language: true,
  jurisdiction: true,
  riskScore: true,
  riskLevel: true,
  clauses: true,
  missingClauses: true,
  recommendations: true,
  droppedClauses: true,
  provider: true,
  model: true,
  promptVersion: true,
  chunks: true,
  createdAt: true,
} satisfies Prisma.ContractAnalysisSelect;

type Row = Prisma.ContractAnalysisGetPayload<{ select: typeof SELECT }>;

export const present = (row: Row): ContractAnalysis =>
  ContractAnalysisSchema.parse({ ...row, createdAt: row.createdAt.toISOString() });

export type ContractAnalysisAnswer =
  | { readonly status: 200; readonly analysis: ContractAnalysis }
  | { readonly status: 202; readonly accepted: AiJobAccepted };

/**
 * Contract analysis over HTTP (D-282), like document summaries (D-148): the document's own access rule (D-126), the
 * office's AI switch first (AI-005). A stored analysis of the current version in the language asked is returned at once
 * (200) unless `force`; otherwise the job is queued (202) and the request audited with it.
 */
@Injectable()
export class ContractAnalysisService {
  constructor(
    private readonly access: AiAccess,
    private readonly documents: DocumentAccessService,
    private readonly jobs: AiJobs,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async request(
    documentId: string,
    { language, force }: CreateContractAnalysisRequest,
  ): Promise<ContractAnalysisAnswer> {
    await this.access.assertEnabled({ feature: CONTRACT_ANALYSIS_FEATURE });
    const document = await this.readable(documentId);
    if (document.status === 'QUARANTINED') {
      throw new AppException('STO-004', 'The document failed its malware scan');
    }
    if (document.status !== 'READY') {
      throw new BusinessRuleException('BIZ-015', 'The document is not ready yet');
    }
    const versionNumber = document.currentVersion;
    const [stored] = force ? [] : await this.newest(documentId, versionNumber, language);
    if (stored) return { status: 200, analysis: present(stored) };
    // Counted without reading the text (it can be millions of characters).
    const withText = await this.prisma.db.documentText.count({
      where: { documentId, versionNumber, NOT: { text: '' } },
    });
    if (withText === 0) {
      throw new BusinessRuleException('BIZ-020', 'The document has no text to analyse');
    }
    const accepted = await this.jobs.enqueue({
      type: ANALYZE_CONTRACT_JOB,
      feature: CONTRACT_ANALYSIS_FEATURE,
      sourceType: 'DOCUMENT',
      sourceId: documentId,
      fields: { documentId, versionNumber, language, ...(force ? { force } : {}) },
      dedupeKey: contractAnalysisDedupeKey(documentId, versionNumber, language, force === true),
      // In the job row's transaction; a joined job was audited when it was created.
      onCreate: (tx, jobId) =>
        this.audit.log(tx, {
          entityType: 'ContractAnalysis',
          entityId: jobId,
          action: 'CREATE',
          newValues: { documentId, versionNumber, language, force: force === true },
        }),
    });
    return { status: 202, accepted };
  }

  /** The newest analysis per language of the document's current version (older versions' analyses are stale). */
  async latest(documentId: string): Promise<ContractAnalysis[]> {
    await this.access.assertEnabled({ feature: CONTRACT_ANALYSIS_FEATURE });
    const document = await this.readable(documentId);
    return (await this.newest(documentId, document.currentVersion)).map(present);
  }

  private async readable(id: string) {
    await this.documents.assertDocumentAccess(id, 'read');
    return this.prisma.db.document.findFirstOrThrow({
      where: { id, deletedAt: null },
      select: { status: true, currentVersion: true },
    });
  }

  private newest(documentId: string, versionNumber: number, language?: 'AR' | 'EN') {
    return this.prisma.db.contractAnalysis.findMany({
      where: {
        documentId,
        versionNumber,
        promptVersion: CONTRACT_ANALYSIS_V1.version,
        ...(language ? { language } : {}),
      },
      orderBy: [{ regeneration: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      // One row per language, the newest (append-only: a re-analysis adds a row).
      distinct: ['language'],
      take: language ? 1 : 2,
      select: SELECT,
    });
  }
}
