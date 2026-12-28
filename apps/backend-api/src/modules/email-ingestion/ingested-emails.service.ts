import { Injectable } from '@nestjs/common';
import type { IngestedEmail, IngestedEmailDetail } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { EmailImporter } from './email-import';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { StorageService } from '../../common/storage/storage.service';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';
import { lockFile } from '../file-participants/file-lock';
import { CaseAccessService } from '../legal-files/case-access.service';

const SELECT = {
  id: true,
  status: true,
  quarantineReason: true,
  fromAddress: true,
  fromName: true,
  subject: true,
  sentAt: true,
  receivedAt: true,
  bodyPurgedAt: true,
  senderUser: { select: { id: true, fullName: true } },
  file: { select: { id: true, fileNumber: true, title: true } },
  attachments: {
    select: {
      id: true,
      originalFilename: true,
      sizeBytes: true,
      status: true,
      skipReason: true,
      documentId: true,
    },
    // In the message's order: ids are time-ordered as they were staged.
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.IngestedEmailSelect;
const DETAIL = {
  ...SELECT,
  toAddresses: true,
  ccAddresses: true,
  bodyText: true,
  senderVerified: true,
  spamFlagged: true,
} satisfies Prisma.IngestedEmailSelect;
type Row = Prisma.IngestedEmailGetPayload<{ select: typeof SELECT }>;
type DetailRow = Prisma.IngestedEmailGetPayload<{ select: typeof DETAIL }>;

/** At most this many emails in one list, newest first. */
const LIMIT = 200;

/**
 * Ingested email (MVP-198, D-300). A file's correspondence: its ACCEPTED emails, for everyone who reads the file. The
 * quarantine: every held email of the office, for the OM (`manage:office`), who accepts it into its file (the
 * attachments become documents recorded as uploaded by the OM) or drops it (the body and staged attachments go).
 */
@Injectable()
export class IngestedEmailsService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly access: CaseAccessService,
    private readonly importer: EmailImporter,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async listForFile(fileId: string): Promise<IngestedEmail[]> {
    await this.access.assertFileAccess(fileId, 'read');
    const rows = await this.prisma.db.ingestedEmail.findMany({
      where: { fileId, status: 'ACCEPTED' },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: LIMIT,
      select: SELECT,
    });
    return rows.map((row) => toEmail(row, false));
  }

  async getForFile(fileId: string, id: string): Promise<IngestedEmailDetail> {
    await this.access.assertFileAccess(fileId, 'read');
    const row = await this.prisma.db.ingestedEmail.findFirst({
      where: { id, fileId, status: 'ACCEPTED' },
      select: DETAIL,
    });
    if (!row) throw new ResourceNotFoundException();
    return toDetail(row, false);
  }

  async listQuarantine(): Promise<IngestedEmail[]> {
    const rows = await this.prisma.db.ingestedEmail.findMany({
      where: { status: 'QUARANTINED' },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: LIMIT,
      select: SELECT,
    });
    return rows.map((row) => toEmail(row, true));
  }

  async getQuarantined(id: string): Promise<IngestedEmailDetail> {
    const row = await this.prisma.db.ingestedEmail.findFirst({
      where: { id, status: 'QUARANTINED' },
      select: DETAIL,
    });
    if (!row) throw new ResourceNotFoundException();
    return toDetail(row, true);
  }

  async accept(id: string): Promise<IngestedEmailDetail> {
    const userId = this.userId();
    const officeId = this.officeId();
    await this.uow.run(async (tx, afterCommit) => {
      const email = await this.lockQuarantined(tx, id);
      // Deleted meanwhile → 404, archived → 422 BIZ-007: reopen the file first.
      await lockFile(tx, officeId, email.fileId);
      await tx.ingestedEmail.update({
        where: { id },
        data: {
          status: 'ACCEPTED',
          quarantineReason: null,
          reviewedById: userId,
          reviewedAt: new Date(),
        },
      });
      const imported = await this.importer.import(tx, afterCommit, {
        emailId: id,
        officeId,
        fileId: email.fileId,
        fromAddress: email.fromAddress,
        subject: email.subject,
        uploaderId: userId,
      });
      await this.audit.log(tx, {
        entityType: 'IngestedEmail',
        entityId: id,
        action: 'UPDATE',
        oldValues: { status: 'QUARANTINED', quarantineReason: email.quarantineReason },
        newValues: { fileId: email.fileId, status: 'ACCEPTED', documents: imported },
      });
    });
    const row = await this.prisma.db.ingestedEmail.findFirstOrThrow({
      where: { id },
      select: DETAIL,
    });
    return toDetail(row, true);
  }

  async drop(id: string): Promise<void> {
    const userId = this.userId();
    await this.uow.run(async (tx, afterCommit) => {
      const email = await this.lockQuarantined(tx, id);
      const staged = await tx.ingestedEmailAttachment.findMany({
        where: { emailId: id, status: 'STORED' },
        select: { storageKey: true },
      });
      await tx.ingestedEmailAttachment.updateMany({
        where: { emailId: id, status: 'STORED' },
        data: { status: 'DISCARDED', storageKey: null },
      });
      const now = new Date();
      await tx.ingestedEmail.update({
        where: { id },
        data: {
          status: 'DROPPED',
          bodyText: null,
          bodyPurgedAt: now,
          reviewedById: userId,
          reviewedAt: now,
        },
      });
      await this.audit.log(tx, {
        entityType: 'IngestedEmail',
        entityId: id,
        action: 'UPDATE',
        oldValues: { status: 'QUARANTINED', quarantineReason: email.quarantineReason },
        newValues: { fileId: email.fileId, status: 'DROPPED', fromAddress: email.fromAddress },
      });
      for (const { storageKey } of staged) {
        if (storageKey)
          afterCommit(
            () => this.storage.delete(storageKey),
            `delete attachment of dropped email ${id}`,
          );
      }
    });
  }

  /** The email under a row lock; 404 if unknown, 422 BIZ-037 if it is not (or no longer) in quarantine. */
  private async lockQuarantined(tx: ScopedTransaction, id: string) {
    await tx.$queryRaw`SELECT 1 FROM ingested_emails WHERE id = ${id}::uuid AND office_id = ${this.officeId()}::uuid FOR UPDATE`;
    const email = await tx.ingestedEmail.findFirst({ where: { id } });
    if (!email) throw new ResourceNotFoundException();
    if (email.status !== 'QUARANTINED') {
      throw new BusinessRuleException('BIZ-037', 'The email was already reviewed');
    }
    return email;
  }

  private userId(): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No user in the request context');
    return userId;
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }
}

function toEmail(row: Row, withFile: boolean): IngestedEmail {
  return {
    id: row.id,
    status: row.status,
    quarantineReason: row.quarantineReason,
    fromAddress: row.fromAddress,
    fromName: row.fromName,
    subject: row.subject,
    sentAt: row.sentAt?.toISOString() ?? null,
    receivedAt: row.receivedAt.toISOString(),
    bodyRemoved: row.bodyPurgedAt !== null,
    sender: row.senderUser,
    attachments: row.attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.originalFilename,
      sizeBytes: Number(attachment.sizeBytes),
      status: attachment.status,
      skipReason: attachment.skipReason,
      documentId: attachment.documentId,
    })),
    file: withFile ? row.file : null,
  };
}

function toDetail(row: DetailRow, withFile: boolean): IngestedEmailDetail {
  return {
    ...toEmail(row, withFile),
    toAddresses: row.toAddresses,
    ccAddresses: row.ccAddresses,
    bodyText: row.bodyText,
    senderVerified: row.senderVerified,
    spamFlagged: row.spamFlagged,
  };
}
