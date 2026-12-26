import { Injectable } from '@nestjs/common';
import type {
  AiJobAccepted,
  CreateEvidenceSuggestionsRequest,
  DecideEvidenceSuggestionRequest,
  EvidenceSuggestion,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import {
  EVIDENCE_FEATURE,
  EVIDENCE_JOB,
  evidenceDedupeKey,
  MAX_EVIDENCE_DOCUMENTS,
} from './evidence-job';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
  ValidationException,
} from '../../common/errors/app.exception';
import { assignedFilesWhere } from '../../common/rbac/case-scope';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';
import { AiAccess } from '../ai/ai-access';
import { AiJobs } from '../ai/ai-jobs';
import { DocumentAccessService } from '../documents/document-access.service';
import { lockFile } from '../file-participants/file-lock';
import { CaseAccessService } from '../legal-files/case-access.service';
import { TimelineService } from '../timeline/timeline.service';

/**
 * shortcut: a file's suggestions shown at once — a run's 30 claims × (5 + 3) and as many decisions fit; page the list when
 * files pass it.
 */
const LIMIT = 500;

const SUGGESTION_SELECT = {
  id: true,
  claimId: true,
  kind: true,
  documentId: true,
  versionNumber: true,
  excerpt: true,
  strength: true,
  rationale: true,
  status: true,
  language: true,
  model: true,
  decidedById: true,
  decidedAt: true,
  createdAt: true,
  document: { select: { name: true } },
} satisfies Prisma.EvidenceSuggestionSelect;

type SuggestionRow = Prisma.EvidenceSuggestionGetPayload<{ select: typeof SUGGESTION_SELECT }>;

export function toSuggestion({
  document,
  documentId,
  versionNumber,
  ...row
}: SuggestionRow): EvidenceSuggestion {
  return {
    ...row,
    document:
      documentId && document && versionNumber !== null
        ? { id: documentId, name: document.name, versionNumber }
        : null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Evidence suggestions over HTTP (D-281). Asking needs the office's AI on (AI-005 first), a visible file with claims and
 * at least one document with text the caller may see (D-126); the job reads those documents only. Reading shows a
 * support only to who may see its document. Accepting or rejecting needs edit rights on the file; an accepted support
 * is the claim's linked evidence and goes on the file's timeline.
 */
@Injectable()
export class EvidenceSuggestionsService {
  constructor(
    private readonly access: AiAccess,
    private readonly jobs: AiJobs,
    private readonly files: CaseAccessService,
    private readonly documents: DocumentAccessService,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly audit: AuditService,
    private readonly timeline: TimelineService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async request(
    fileId: string,
    { language }: CreateEvidenceSuggestionsRequest,
  ): Promise<AiJobAccepted> {
    await this.access.assertEnabled({ feature: EVIDENCE_FEATURE });
    await this.files.assertFileAccess(fileId, 'read');
    const { userId, role } = this.caller();
    const db = this.prisma.db;
    if ((await db.fileClaim.count({ where: { fileId } })) === 0) {
      throw new ValidationException([{ field: 'claims', message: 'validation.required' }]);
    }
    const visible = await db.document.findMany({
      where: { AND: [{ fileId, status: 'READY' }, this.documents.visibleWhere()] },
      orderBy: { id: 'desc' },
      // shortcut: the newest 30 with text are looked for among the newest 500, page when files pass it.
      take: 500,
      select: { id: true, currentVersion: true },
    });
    // Ids only: the text can be millions of characters.
    const withText =
      visible.length === 0
        ? []
        : await db.documentText.findMany({
            where: {
              OR: visible.map((d) => ({ documentId: d.id, versionNumber: d.currentVersion })),
              NOT: { text: '' },
            },
            orderBy: { documentId: 'desc' },
            take: MAX_EVIDENCE_DOCUMENTS,
            select: { documentId: true },
          });
    if (withText.length === 0) {
      throw new BusinessRuleException('BIZ-020', 'No document of the file has text to read');
    }
    const seesConfidential =
      role === 'OFFICE_MANAGER' ||
      (await db.legalFile.count({ where: { AND: [{ id: fileId }, assignedFilesWhere(userId)] } })) >
        0;
    return this.jobs.enqueue({
      type: EVIDENCE_JOB,
      feature: EVIDENCE_FEATURE,
      fields: {
        fileId,
        language,
        documentIds: withText.map((t) => t.documentId),
        seesConfidential,
      },
      dedupeKey: evidenceDedupeKey(fileId, language),
    });
  }

  /**
   * Suggestions the caller may see: a support follows its document (D-126), and every row of a run that read a
   * confidential document — its rationale may tell about it — is for its creator, the office manager and the file's people.
   */
  private visibleWhere(): Prisma.EvidenceSuggestionWhereInput {
    const { userId, role } = this.caller();
    const byDocument: Prisma.EvidenceSuggestionWhereInput = {
      OR: [{ kind: 'MISSING' }, { document: this.documents.visibleWhere() }],
    };
    if (role === 'OFFICE_MANAGER') return byDocument;
    const byRun: Prisma.EvidenceSuggestionWhereInput = {
      OR: [
        { isConfidential: false },
        { createdById: userId },
        { claim: { file: assignedFilesWhere(userId) } },
      ],
    };
    return { AND: [byDocument, byRun] };
  }

  private caller() {
    const officeId = this.cls.get('officeId');
    const userId = this.cls.get('userId');
    const role = this.cls.get('role');
    if (!officeId || !userId || !role) throw new Error('No office caller in the request context');
    return { officeId, userId, role };
  }

  /** The file's suggestions the caller may see, by claim, supports first. */
  async list(fileId: string): Promise<EvidenceSuggestion[]> {
    await this.access.assertEnabled({ feature: EVIDENCE_FEATURE });
    await this.files.assertFileAccess(fileId, 'read');
    const rows = await this.prisma.db.evidenceSuggestion.findMany({
      where: { AND: [{ fileId }, this.visibleWhere()] },
      orderBy: [{ claimId: 'asc' }, { kind: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: LIMIT,
      select: SUGGESTION_SELECT,
    });
    return rows.map(toSuggestion);
  }

  async decide(
    fileId: string,
    suggestionId: string,
    { status }: DecideEvidenceSuggestionRequest,
  ): Promise<EvidenceSuggestion> {
    const { officeId, userId } = this.caller();
    await this.files.assertFileAccess(fileId, 'write');
    return this.uow.run(async (tx) => {
      await lockFile(tx, officeId, fileId);
      const before = await tx.evidenceSuggestion.findFirst({
        where: { AND: [{ id: suggestionId, fileId }, this.visibleWhere()] },
        select: SUGGESTION_SELECT,
      });
      if (!before) throw new ResourceNotFoundException();
      if (before.status === status) return toSuggestion(before);
      const row = await tx.evidenceSuggestion.update({
        where: { id: suggestionId },
        data: { status, decidedById: userId, decidedAt: new Date() },
        select: SUGGESTION_SELECT,
      });
      // Overlapping runs may both have proposed the pair: one decision settles it.
      if (row.kind === 'SUPPORT') {
        await tx.evidenceSuggestion.deleteMany({
          where: {
            id: { not: suggestionId },
            claimId: row.claimId,
            documentId: row.documentId,
            status: 'PROPOSED',
          },
        });
      }
      await this.audit.log(tx, {
        entityType: 'EvidenceSuggestion',
        entityId: suggestionId,
        action: 'UPDATE',
        oldValues: { status: before.status },
        newValues: { status, fileId, claimId: row.claimId, documentId: row.documentId },
      });
      if (status === 'ACCEPTED' && row.kind === 'SUPPORT' && row.documentId) {
        // On the document, like a summary: hidden from who may not see a confidential one (D-126).
        await this.timeline.record(tx, {
          fileId,
          eventType: 'EVIDENCE_ACCEPTED',
          sourceType: 'Document',
          sourceId: row.documentId,
          actorId: userId,
          payload: { suggestionId, claimId: row.claimId },
        });
      }
      return toSuggestion(row);
    });
  }
}
