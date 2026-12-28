import { createReadStream } from 'node:fs';

import { Injectable } from '@nestjs/common';
import type { InboundEmailReceipt } from '@nexlegtiq/shared-contracts';
import type { OfficeId } from '@nexlegtiq/shared-types';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';

import { tokenOfAddress } from './email-address';
import { INGEST_EMAIL_JOB, ingestEmailJobId } from './email-jobs';
import { MAX_ATTACHMENTS, readInboundForm } from './inbound-form';
import type { SpooledFile } from './inbound-form';
import { verifyMailgunSignature } from './mailgun-signature';
import { parseMailgunMessage } from './parsed-message';
import type { ParsedMessage } from './parsed-message';
import { ReplayGuard } from './replay-guard';
import type { RequestContext } from '../../common/context/request-context';
import { AppException, ResourceNotFoundException } from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { Prisma } from '../../generated/prisma/client';
import { sniffFileType } from '../documents/upload/file-type';
import { discardBody } from '../documents/upload/multipart';

/** One message may name at most this many file addresses (forwarded to several files at once). */
const MAX_FILES_PER_MESSAGE = 5;

interface Target {
  readonly officeId: OfficeId;
  readonly fileId: string;
}

interface StagedAttachment {
  readonly id: string;
  readonly originalFilename: string;
  readonly sizeBytes: number;
  readonly status: 'STORED' | 'SKIPPED';
  readonly skipReason: string | null;
  readonly mimeType: string | null;
  readonly checksumSha256: string | null;
  readonly storageKey: string | null;
}

const notAccepted = () =>
  new AppException('EXT-003', 'No file address of this deployment among the recipients');

/**
 * Mailgun's Routes `forward()` post (MVP-198, D-300). The whole post is read first (to temporary disk), then: the
 * signature (401 AUTH-003, logged without the message), a replay of an already handled post (401), the file addresses
 * among the recipients (none live → 406 EXT-003, which Mailgun does not retry). For each file, in its office: a known
 * Message-Id is skipped; otherwise the attachments are judged by their bytes and staged in storage, the email recorded
 * RECEIVED, and the `batch-ingest` job applies the sender rule. 202 with the number of emails recorded.
 */
@Injectable()
export class InboundEmailReceiver {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly tenant: TenantRunner,
    private readonly uow: UnitOfWork,
    private readonly storage: StorageService,
    private readonly queues: QueueProducer,
    private readonly replays: ReplayGuard,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(InboundEmailReceiver.name);
  }

  async receive(req: Request): Promise<InboundEmailReceipt> {
    const inbound = this.config.inboundEmail;
    if (!inbound) {
      await discardBody(req);
      throw new ResourceNotFoundException();
    }
    const form = await readInboundForm(req);
    try {
      const verdict = verifyMailgunSignature(form.fields, inbound.signingKey);
      if (verdict !== 'valid') {
        this.logger.warn({ verdict }, 'Inbound email refused: bad signature');
        throw new AppException('AUTH-003', 'Invalid webhook signature');
      }
      const token = form.fields.token ?? '';
      if (await this.replays.seen(token)) {
        this.logger.warn('Inbound email refused: signature already used');
        throw new AppException('AUTH-003', 'Invalid webhook signature');
      }
      const message = parseMailgunMessage(form.fields);
      const targets = await this.targets(message, inbound.domain);
      let accepted = 0;
      for (const target of targets) {
        accepted += await this.tenant.run({ officeId: target.officeId }, () =>
          this.record(target.fileId, message, form.files),
        );
      }
      await this.replays.remember(token);
      this.logger.info({ files: targets.length, accepted }, 'Inbound email received');
      return { accepted };
    } finally {
      await form.cleanup();
    }
  }

  /** The live files whose address is among the recipients (Mailgun's, else the To and Cc headers). */
  private async targets(message: ParsedMessage, domain: string): Promise<Target[]> {
    const candidates =
      message.recipients.length > 0 ? message.recipients : [...message.to, ...message.cc];
    const tokens = [
      ...new Set(
        candidates
          .map((address) => tokenOfAddress(address, domain))
          .filter((token): token is string => token !== null),
      ),
    ].slice(0, MAX_FILES_PER_MESSAGE);
    if (tokens.length === 0) throw notAccepted();
    // unscoped: the token is the only thing that names the office (D-300).
    const rows = await this.prisma.unscoped().fileEmailAddress.findMany({
      where: { token: { in: tokens } },
      select: {
        officeId: true,
        fileId: true,
        file: { select: { deletedAt: true } },
        office: { select: { isActive: true, purgedAt: true, deletionScheduledFor: true } },
      },
    });
    const live = rows.filter(
      (row) =>
        row.file.deletedAt === null &&
        row.office.isActive &&
        row.office.purgedAt === null &&
        row.office.deletionScheduledFor === null,
    );
    if (live.length === 0) throw notAccepted();
    return live.map((row) => ({ officeId: row.officeId as OfficeId, fileId: row.fileId }));
  }

  /** In the file's office: 1 when recorded, 0 when this Message-Id is already in the file. */
  private async record(
    fileId: string,
    message: ParsedMessage,
    files: readonly SpooledFile[],
  ): Promise<number> {
    const known = await this.prisma.db.ingestedEmail.findFirst({
      where: { fileId, messageId: message.messageId },
      select: { id: true },
    });
    if (known) return 0;
    const emailId = uuidV7();
    const staged = await this.stage(fileId, files);
    const stored = staged.flatMap((attachment) =>
      attachment.storageKey ? [attachment.storageKey] : [],
    );
    const discard = () =>
      Promise.allSettled(stored.map((key) => this.storage.delete(key))).then(() => undefined);
    try {
      await this.uow.run(async (tx, afterCommit) => {
        const officeId = this.tenantOffice();
        await tx.ingestedEmail.create({
          data: {
            id: emailId,
            officeId,
            fileId,
            messageId: message.messageId,
            fromAddress: message.from?.address ?? '',
            fromName: message.from?.name ?? null,
            toAddresses: [...message.to],
            ccAddresses: [...message.cc],
            subject: message.subject,
            sentAt: message.sentAt,
            bodyText: message.bodyText,
            senderVerified: message.senderVerified,
            spamFlagged: message.spamFlagged,
          },
        });
        if (staged.length > 0) {
          await tx.ingestedEmailAttachment.createMany({
            data: staged.map((attachment) => ({ ...attachment, officeId, emailId })),
          });
        }
        const job = { emailId };
        afterCommit(
          () =>
            this.queues.enqueue(QUEUE.BATCH_INGEST, INGEST_EMAIL_JOB, job, {
              jobId: ingestEmailJobId(job),
            }),
          `enqueue the intake of email ${emailId}`,
        );
      });
      return 1;
    } catch (error) {
      await discard();
      // The same message arriving twice at once: the other post recorded it.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return 0;
      throw error;
    }
  }

  /** Judges each attachment by its bytes (the documents' types, 50 MiB) and stages the allowed ones in storage. */
  private async stage(fileId: string, files: readonly SpooledFile[]): Promise<StagedAttachment[]> {
    const staged: StagedAttachment[] = [];
    try {
      for (const [index, file] of files.entries()) {
        const id = uuidV7();
        const base = { id, originalFilename: file.filename, sizeBytes: file.sizeBytes };
        const skip = (skipReason: string): StagedAttachment => ({
          ...base,
          status: 'SKIPPED',
          skipReason,
          mimeType: null,
          checksumSha256: null,
          storageKey: null,
        });
        if (file.overCount || index >= MAX_ATTACHMENTS) {
          staged.push(skip('VAL-001'));
          continue;
        }
        if (file.tooLarge || !file.path) {
          staged.push(skip('VAL-006'));
          continue;
        }
        const type = sniffFileType(file.head, file.filename);
        if (!type) {
          staged.push(skip('VAL-005'));
          continue;
        }
        const key = this.storage.keyFor(fileId, id, `${uuidV7()}.${type.ext}`);
        await this.storage.put(key, createReadStream(file.path), {
          contentType: type.mimeType,
          contentLength: file.sizeBytes,
        });
        staged.push({
          ...base,
          status: 'STORED',
          skipReason: null,
          mimeType: type.mimeType,
          checksumSha256: file.checksumSha256,
          storageKey: key,
        });
      }
      return staged;
    } catch (error) {
      await Promise.allSettled(
        staged.flatMap((attachment) =>
          attachment.storageKey ? [this.storage.delete(attachment.storageKey)] : [],
        ),
      );
      throw error;
    }
  }

  private tenantOffice(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context');
    return officeId;
  }
}
