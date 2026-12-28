import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';

import { EmailImporter } from './email-import';
import type { IngestEmailJob } from './email-jobs';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { UnitOfWork } from '../../database/unit-of-work';
import type { AfterCommit, ScopedTransaction } from '../../database/unit-of-work';
import type { EmailQuarantineReason } from '../../generated/prisma/enums';

export type IntakeOutcome = 'ACCEPTED' | 'QUARANTINED' | 'SKIPPED';

/** The sender rule's verdict (D-300), in the order the reasons are checked. */
export function quarantineReason(facts: {
  readonly fileArchived: boolean;
  readonly spamFlagged: boolean;
  readonly senderIsUser: boolean;
  readonly senderVerified: boolean;
}): EmailQuarantineReason | null {
  if (facts.fileArchived) return 'FILE_ARCHIVED';
  if (facts.spamFlagged) return 'SPAM';
  if (!facts.senderIsUser) return 'UNKNOWN_SENDER';
  if (!facts.senderVerified) return 'UNVERIFIED_SENDER';
  return null;
}

/**
 * The `ingest-email` job (D-300), in the email's office: owner's rule of 2026-12-25 — only senders whose address is an
 * active user of the office are taken in; everyone else waits in quarantine for the OM to accept or drop. The From
 * address alone can be forged, so an office user's mail is taken in only when the provider vouched for its domain
 * (DKIM or SPF, aligned) and did not flag it as spam. An email no longer RECEIVED is left as it is (the job is
 * idempotent); one whose file was deleted meanwhile is dropped with its attachments.
 */
@Injectable()
export class EmailIntake {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly uow: UnitOfWork,
    private readonly importer: EmailImporter,
    private readonly audit: AuditService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(EmailIntake.name);
  }

  async run({ emailId }: IngestEmailJob): Promise<IntakeOutcome> {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the job context');
    return this.uow.run(async (tx, afterCommit) => {
      await tx.$queryRaw`SELECT 1 FROM ingested_emails WHERE id = ${emailId}::uuid AND office_id = ${officeId}::uuid FOR UPDATE`;
      const email = await tx.ingestedEmail.findFirst({
        where: { id: emailId, status: 'RECEIVED' },
      });
      if (!email) return 'SKIPPED';
      const file = await tx.legalFile.findFirst({
        where: { id: email.fileId },
        select: { status: true, deletedAt: true },
      });
      if (!file || file.deletedAt) {
        await this.dropForDeletedFile(tx, afterCommit, emailId);
        return 'SKIPPED';
      }
      const sender = await this.officeUser(tx, email.fromAddress);
      const reason = quarantineReason({
        fileArchived: file.status === 'ARCHIVED',
        spamFlagged: email.spamFlagged,
        senderIsUser: sender !== null,
        senderVerified: email.senderVerified,
      });
      const audit = {
        fileId: email.fileId,
        fromAddress: email.fromAddress,
        messageId: email.messageId,
        senderVerified: email.senderVerified,
        spamFlagged: email.spamFlagged,
      };
      if (reason !== null || !sender) {
        await tx.ingestedEmail.update({
          where: { id: emailId },
          data: {
            status: 'QUARANTINED',
            quarantineReason: reason ?? 'UNKNOWN_SENDER',
            senderUserId: sender?.id,
          },
        });
        await this.audit.log(tx, {
          entityType: 'IngestedEmail',
          entityId: emailId,
          action: 'CREATE',
          userId: null,
          newValues: { ...audit, status: 'QUARANTINED', quarantineReason: reason },
        });
        return 'QUARANTINED';
      }
      await tx.ingestedEmail.update({
        where: { id: emailId },
        data: { status: 'ACCEPTED', senderUserId: sender.id },
      });
      const imported = await this.importer.import(tx, afterCommit, {
        emailId,
        officeId,
        fileId: email.fileId,
        fromAddress: email.fromAddress,
        subject: email.subject,
        uploaderId: sender.id,
      });
      await this.audit.log(tx, {
        entityType: 'IngestedEmail',
        entityId: emailId,
        action: 'CREATE',
        userId: null,
        newValues: { ...audit, status: 'ACCEPTED', senderUserId: sender.id, documents: imported },
      });
      return 'ACCEPTED';
    });
  }

  /** `email` is citext and unique: the office's active user with this address, if any. */
  private officeUser(tx: ScopedTransaction, address: string): Promise<{ id: string } | null> {
    if (!address) return Promise.resolve(null);
    return tx.user.findFirst({ where: { email: address, isActive: true }, select: { id: true } });
  }

  /** The file was deleted after the email arrived: nothing to file it in. */
  private async dropForDeletedFile(
    tx: ScopedTransaction,
    afterCommit: AfterCommit,
    emailId: string,
  ): Promise<void> {
    const staged = await tx.ingestedEmailAttachment.findMany({
      where: { emailId, status: 'STORED' },
      select: { storageKey: true },
    });
    await tx.ingestedEmailAttachment.updateMany({
      where: { emailId, status: 'STORED' },
      data: { status: 'DISCARDED', storageKey: null },
    });
    await tx.ingestedEmail.update({
      where: { id: emailId },
      data: { status: 'DROPPED', bodyText: null, bodyPurgedAt: new Date() },
    });
    for (const { storageKey } of staged) {
      if (storageKey) {
        afterCommit(
          () => this.importer.discard(storageKey),
          `delete attachment of email ${emailId}`,
        );
      }
    }
  }
}
