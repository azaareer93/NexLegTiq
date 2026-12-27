import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { MergeOverridesSchema } from '@nexlegtiq/shared-contracts';
import type { DocumentType, TemplateCategory } from '@nexlegtiq/shared-types';
import { UnrecoverableError } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';

import { documentPage } from './document-page';
import { renderDocx } from './docx';
import { fillTemplate, plainText } from './filled-html';
import { findTemplate, overridesContext, templateName } from './generated-document-rows';
import type { GenerateDocumentJob } from './generated-document-rows';
import { MergeValues } from './merge-values';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { AppException } from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { StorageService } from '../../common/storage/storage.service';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { documentJobId, SCAN_DOCUMENT_JOB } from '../documents/document-jobs';
import { clip } from '../documents/extraction/extract-text';
import { TEMPLATE_TEXT_ENGINE } from '../documents/extraction/version-text';
import { UploadIntake } from '../documents/upload/upload-intake';
import { printPdf } from '../invoices/pdf/chromium';
import { TimelineService } from '../timeline/timeline.service';

const FORMATS = {
  PDF: { ext: 'pdf', mimeType: 'application/pdf' },
  DOCX: {
    ext: 'docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
} as const;

/** The document type a template category gives (the user can change it afterwards). */
const TYPE_OF: Readonly<Partial<Record<TemplateCategory, DocumentType>>> = {
  NDA: 'NDA',
  LEGAL_NOTICE: 'LEGAL_NOTICE',
  POA: 'POWER_OF_ATTORNEY',
  DEMAND_LETTER: 'DEMAND_LETTER',
  WILL: 'WILL',
  EMPLOYMENT: 'CONTRACT_DRAFT',
  RENTAL: 'CONTRACT_DRAFT',
  COMPANY_FORMATION: 'CONTRACT_DRAFT',
};

/** A file name without the characters file systems refuse. */
const fileName = (name: string, ext: string) => {
  const safe = Array.from(name, (char) => (char.charCodeAt(0) < 0x20 ? '_' : char)).join('');
  return `${safe.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'document'}.${ext}`;
};

/**
 * `report/generate-document` (MVP-189, D-283), run in the file's office: fills the template again with the file as it
 * now is (and the user's overrides), prints it (Chromium, as invoices, D-171) or writes the DOCX, and stores it like an
 * upload: `{officeId}/{fileId}/{documentId}/…`, the storage quota, a Document (version 1, SCANNING) with the template's
 * text, a timeline event and an audit row by the requester — then the usual scan and processing (D-126). A job no
 * longer QUEUED does nothing; after its last attempt it is FAILED with the error's code.
 */
@Injectable()
export class GeneratedDocumentBuilder {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService<RequestContext>,
    private readonly storage: StorageService,
    private readonly intake: UploadIntake,
    private readonly merge: MergeValues,
    private readonly cipher: FieldCipher,
    private readonly timeline: TimelineService,
    private readonly audit: AuditService,
    private readonly queues: QueueProducer,
    private readonly config: AppConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(GeneratedDocumentBuilder.name);
  }

  async run(
    job: GenerateDocumentJob,
    signal: AbortSignal,
    lastAttempt: boolean,
  ): Promise<Record<string, unknown>> {
    try {
      return await this.build(job, signal);
    } catch (error) {
      if (lastAttempt || error instanceof UnrecoverableError || error instanceof AppException) {
        await this.fail(job.generatedDocumentId, error);
      }
      throw error instanceof AppException ? new UnrecoverableError(error.code) : error;
    }
  }

  private async build(
    job: GenerateDocumentJob,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const row = await this.prisma.db.generatedDocument.findFirst({
      where: { id: job.generatedDocumentId, status: 'QUEUED' },
      select: { id: true, fileId: true, templateId: true, format: true, createdById: true },
    });
    if (!row) return { skipped: 'NOT_QUEUED' };
    const template = await findTemplate(this.prisma.db, row.templateId);
    const values = await this.merge.load({
      fileId: row.fileId,
      userId: row.createdById,
      language: template.language,
    });
    const filled = fillTemplate(template.body, values, this.overrides(job));
    const format = FORMATS[row.format];
    const content =
      row.format === 'PDF'
        ? await printPdf(
            this.config.chromiumPath,
            documentPage(filled.html, template.language),
            signal,
          )
        : await renderDocx(filled.html, template.language);
    signal.throwIfAborted();
    await this.intake.assertRoomFor(BigInt(content.length));
    const documentId = uuidV7();
    const name = templateName(template);
    const stored = {
      originalFilename: fileName(name, format.ext),
      mimeType: format.mimeType,
      sizeBytes: BigInt(content.length),
      checksumSha256: createHash('sha256').update(content).digest('hex'),
      storageKey: this.storage.keyFor(row.fileId, documentId, `${uuidV7()}.${format.ext}`),
    };
    await this.storage.put(stored.storageKey, content, {
      contentType: format.mimeType,
      contentLength: content.length,
    });
    try {
      await this.uow.run(async (tx, afterCommit) => {
        await this.intake.recheck(tx, { fileId: row.fileId });
        const documentType = TYPE_OF[template.category] ?? 'OTHER';
        await tx.document.create({
          data: {
            id: documentId,
            officeId: this.officeId(),
            fileId: row.fileId,
            name,
            documentType,
            status: 'SCANNING',
            uploadedById: row.createdById,
            ...stored,
          },
        });
        await tx.documentVersion.create({
          data: {
            officeId: this.officeId(),
            documentId,
            versionNumber: 1,
            createdById: row.createdById,
            ...stored,
          },
        });
        // The text as written, for search: a PDF's text layer reads Arabic back in visual order.
        await tx.documentText.create({
          data: {
            officeId: this.officeId(),
            documentId,
            versionNumber: 1,
            text: clip(plainText(filled.html)),
            ocrEngine: TEMPLATE_TEXT_ENGINE,
          },
        });
        const { count } = await tx.generatedDocument.updateMany({
          where: { id: row.id, status: 'QUEUED' },
          data: {
            status: 'READY',
            documentId,
            completedAt: new Date(),
            templateUpdatedAt: template.updatedAt,
            fieldsUsed: filled.fields,
            missingFields: filled.missing,
            overriddenFields: filled.overridden,
          },
        });
        if (count === 0) throw new Error('Generation finished by another run');
        await this.timeline.record(tx, {
          fileId: row.fileId,
          eventType: 'DOCUMENT_UPLOADED',
          sourceType: 'Document',
          sourceId: documentId,
          actorId: row.createdById,
          payload: { name, versionNumber: 1 },
        });
        await this.audit.log(tx, {
          entityType: 'Document',
          entityId: documentId,
          action: 'CREATE',
          userId: row.createdById,
          newValues: { fileId: row.fileId, name, documentType, generatedDocumentId: row.id },
        });
        const scan = { documentId, versionNumber: 1 };
        afterCommit(
          () =>
            this.queues.enqueue(QUEUE.OCR, SCAN_DOCUMENT_JOB, scan, {
              jobId: documentJobId('scan', scan),
            }),
          'enqueue generated document scan',
        );
      });
    } catch (error) {
      await this.intake.discard(stored.storageKey);
      throw error;
    }
    this.logger.info({ generatedDocumentId: row.id, documentId }, 'Document generated');
    return { documentId };
  }

  /** The overrides sent with the job, decrypted and checked again (a job payload is not trusted input either). */
  private overrides(job: GenerateDocumentJob): Record<string, string> {
    if (!job.overrides) return {};
    const plain = this.cipher.decrypt(
      job.overrides,
      overridesContext(this.officeId(), job.generatedDocumentId),
    );
    return MergeOverridesSchema.parse(JSON.parse(plain));
  }

  private async fail(id: string, error: unknown): Promise<void> {
    const errorCode = error instanceof AppException ? error.code : 'SYS-001';
    try {
      await this.prisma.db.generatedDocument.updateMany({
        where: { id, status: 'QUEUED' },
        data: { status: 'FAILED', errorCode, completedAt: new Date() },
      });
    } catch (markError) {
      this.logger.error(
        { err: markError, generatedDocumentId: id },
        'Generation not marked FAILED',
      );
    }
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the job context');
    return officeId;
  }
}
