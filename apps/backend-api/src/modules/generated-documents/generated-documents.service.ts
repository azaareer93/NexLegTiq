import { Injectable } from '@nestjs/common';
import type {
  GenerateDocumentPreviewRequest,
  GenerateDocumentRequest,
  GeneratedDocument,
  GeneratedDocumentPreview,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { fillTemplate } from './filled-html';
import type { FilledTemplate } from './filled-html';
import {
  findTemplate,
  GENERATE_DOCUMENT_JOB,
  GENERATED_SELECT,
  overridesContext,
  templateName,
  toGeneratedDocument,
} from './generated-document-rows';
import type { GenerateDocumentJob, TemplateRow } from './generated-document-rows';
import { MergeValues } from './merge-values';
import { AuditService } from '../../common/audit/audit.service';
import type { AuditClient } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { CaseAccessService } from '../legal-files/case-access.service';

/**
 * Documents generated from a template into a file (MVP-189, D-283): a preview lists the fields still without a value,
 * then generation answers 202 with the job, which the `report` worker turns into a Document (version 1). Both need the
 * right to add documents to the file (`upload:document` on the route, `contribute` here); another office's file or
 * template is 404.
 */
@Injectable()
export class GeneratedDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService<RequestContext>,
    private readonly files: CaseAccessService,
    private readonly merge: MergeValues,
    private readonly cipher: FieldCipher,
    private readonly queues: QueueProducer,
    private readonly audit: AuditService,
  ) {}

  async preview(
    fileId: string,
    body: GenerateDocumentPreviewRequest,
  ): Promise<GeneratedDocumentPreview> {
    const { filled } = await this.fill(fileId, body);
    return { html: filled.html, fields: filled.fields, missingFields: filled.missing };
  }

  async generate(
    fileId: string,
    body: GenerateDocumentRequest,
    client: AuditClient,
  ): Promise<GeneratedDocument> {
    const { template, filled } = await this.fill(fileId, body);
    const id = uuidV7();
    const officeId = this.officeId();
    const row = await this.uow.run(async (tx, afterCommit) => {
      const created = await tx.generatedDocument.create({
        data: {
          id,
          officeId,
          fileId,
          templateId: template.id,
          templateName: templateName(template),
          templateUpdatedAt: template.updatedAt,
          language: template.language,
          format: body.format,
          fieldsUsed: filled.fields,
          missingFields: filled.missing,
          overriddenFields: filled.overridden,
          createdById: this.userId(),
        },
        select: GENERATED_SELECT,
      });
      // Field names only: an override may be an identity number.
      await this.audit.log(
        tx,
        {
          entityType: 'GeneratedDocument',
          entityId: id,
          action: 'CREATE',
          newValues: {
            fileId,
            templateId: template.id,
            format: body.format,
            overriddenFields: filled.overridden,
          },
        },
        client,
      );
      const job: GenerateDocumentJob = {
        generatedDocumentId: id,
        ...(filled.overridden.length > 0 && {
          overrides: this.cipher.encrypt(
            JSON.stringify(body.overrides),
            overridesContext(officeId, id),
          ),
        }),
      };
      afterCommit(
        () =>
          this.queues.enqueue(QUEUE.REPORT, GENERATE_DOCUMENT_JOB, job, {
            jobId: `generate-document-${id}`,
          }),
        'enqueue generate-document',
      );
      return created;
    });
    return toGeneratedDocument(row);
  }

  async get(fileId: string, id: string): Promise<GeneratedDocument> {
    await this.files.assertFileAccess(fileId, 'read');
    const row = await this.prisma.db.generatedDocument.findFirst({
      where: { id, fileId },
      select: GENERATED_SELECT,
    });
    if (!row) throw new ResourceNotFoundException();
    return toGeneratedDocument(row);
  }

  private async fill(
    fileId: string,
    body: GenerateDocumentPreviewRequest,
  ): Promise<{ template: TemplateRow; filled: FilledTemplate }> {
    await this.files.assertFileAccess(fileId, 'contribute');
    const template = await findTemplate(this.prisma.db, body.templateId);
    const values = await this.merge.load({
      fileId,
      userId: this.userId(),
      language: template.language,
    });
    return { template, filled: fillTemplate(template.body, values, body.overrides) };
  }

  private officeId(): string {
    // Guarded routes always set it; its absence is a wiring error (500).
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }

  private userId(): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No user in the request context');
    return userId;
  }
}
