import { Injectable } from '@nestjs/common';
import type {
  AiJobAccepted,
  AskCaseQuestionRequest,
  CaseAnswer,
} from '@nexlegtiq/shared-contracts';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';

import {
  answerKey,
  CASE_QA_FEATURE,
  CASE_QA_JOB,
  caseQaDedupeKey,
  questionContext,
  StoredAnswerSchema,
} from './case-qa-job';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { FieldCipher } from '../../common/crypto/field-cipher';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { AiAccess } from '../ai/ai-access';
import { AiCache } from '../ai/ai-cache';
import { AiExecutor } from '../ai/ai-executor';
import { AiJobs } from '../ai/ai-jobs';
import { DocumentAccessService } from '../documents/document-access.service';
import { CaseAccessService } from '../legal-files/case-access.service';

/** shortcut: the newest 500 indexed documents of a file are searched; page them when files pass it. */
const MAX_DOCUMENTS = 500;

/**
 * Questions about a file (D-290). Asking needs the office's AI on (AI-005 first), a visible file and at least one
 * document the caller may see that is indexed by the current embedding model (else BIZ-034 — also while embeddings are
 * off for the deployment). The answer is read by who asked, while they still see everything the model read.
 */
@Injectable()
export class CaseQuestionsService {
  constructor(
    private readonly access: AiAccess,
    private readonly executor: AiExecutor,
    private readonly jobs: AiJobs,
    private readonly cache: AiCache,
    private readonly files: CaseAccessService,
    private readonly documents: DocumentAccessService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cipher: FieldCipher,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async ask(
    fileId: string,
    { question, language }: AskCaseQuestionRequest,
  ): Promise<AiJobAccepted> {
    await this.access.assertEnabled({ feature: CASE_QA_FEATURE });
    await this.files.assertFileAccess(fileId, 'read');
    const documentIds = await this.searchable(fileId);
    if (documentIds.length === 0) {
      throw new BusinessRuleException('BIZ-034', 'No document of the file is indexed');
    }
    return this.jobs.enqueue({
      type: CASE_QA_JOB,
      feature: CASE_QA_FEATURE,
      fields: {
        fileId,
        language,
        questionEncrypted: this.cipher.encrypt(question, questionContext(this.officeId(), fileId)),
        documentIds,
      },
      dedupeKey: caseQaDedupeKey(fileId, language, question),
      // That a question was asked, never its words: they may name people.
      onCreate: (tx, jobId) =>
        this.audit.log(tx, {
          entityType: 'CaseQuestion',
          entityId: jobId,
          action: 'CREATE',
          newValues: { fileId, language, documents: documentIds.length },
        }),
    });
  }

  /** The answer of the caller's own job while it is kept (24 h); 404 also once a document it read is out of reach. */
  async answer(fileId: string, jobId: string): Promise<CaseAnswer> {
    await this.access.assertEnabled({ feature: CASE_QA_FEATURE });
    await this.files.assertFileAccess(fileId, 'read');
    await this.jobs.get(jobId);
    const stored = StoredAnswerSchema.safeParse(
      await this.cache.get(this.officeId(), answerKey(jobId)),
    );
    if (!stored.success || stored.data.fileId !== fileId) throw new ResourceNotFoundException();
    const { documentIds, answer } = stored.data;
    const visible = await this.prisma.db.document.count({
      where: { AND: [{ id: { in: documentIds } }, this.documents.visibleWhere()] },
    });
    if (visible !== documentIds.length) throw new ResourceNotFoundException();
    return answer;
  }

  private async searchable(fileId: string): Promise<string[]> {
    const model = this.executor.embeddingModel;
    if (!model) return [];
    const rows = await this.prisma.db.document.findMany({
      where: {
        AND: [
          { fileId, status: 'READY', chunks: { some: { model } } },
          this.documents.visibleWhere(),
        ],
      },
      orderBy: { id: 'desc' },
      take: MAX_DOCUMENTS,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  private officeId(): OfficeId {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of a case question');
    return officeId;
  }
}
