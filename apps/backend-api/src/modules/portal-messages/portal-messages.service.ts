import { Injectable } from '@nestjs/common';
import type {
  PortalConversation,
  PortalMessage,
  PortalMessageQuery,
  PortalOfficeAccess,
  PortalReadResult,
  PortalUnreadCount,
} from '@nexlegtiq/shared-contracts';
import type { OfficeId } from '@nexlegtiq/shared-types';

import { dueForNotice, MESSAGE_SELECT, readPage, toMessage } from './conversation';
import { PortalMessageNotifier } from './portal-message-notifier';
import { auditRow } from '../../common/audit/audit.service';
import type { ClientInfo } from '../../common/context/client-info';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';
import { lockFile } from '../file-participants/file-lock';
import { PortalAccounts } from '../portal-auth/portal-accounts';
import { TimelineService } from '../timeline/timeline.service';

/** A live file the grant's client is linked to (D-003): the only files a portal account reaches. */
const clientFiles = (clientId: string) =>
  ({ deletedAt: null, clients: { some: { clientId } } }) satisfies Prisma.LegalFileWhereInput;

/**
 * The client side of portal messaging (MVP-202, D-280): on each of its files a portal account has one conversation with
 * the office, created by its first message. It reads and writes only its own conversation, in the office of the grant
 * that reaches the file; another account's, another client's or another office's file is 404, as if it did not exist.
 * A message is encrypted at rest, audited (never its text) and, when the client takes a turn (the first message, or the
 * first after the office wrote), recorded on the file's timeline as CLIENT_MESSAGE — an internal event, not shown back
 * on the portal's own timeline (its messages are already there).
 */
@Injectable()
export class PortalMessagesService {
  constructor(
    private readonly accounts: PortalAccounts,
    private readonly tenants: TenantRunner,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly cipher: FieldCipher,
    private readonly timeline: TimelineService,
    private readonly notifier: PortalMessageNotifier,
  ) {}

  async conversation(
    clientUserId: string,
    fileId: string,
    query: PortalMessageQuery,
  ): Promise<PortalConversation> {
    return this.withFile(clientUserId, fileId, async (grant) => {
      const thread = await this.prisma.db.portalThread.findFirst({
        where: { fileId, clientUserId },
        select: { id: true, status: true },
      });
      if (!thread) return { thread: null, items: [], nextCursor: null };
      const page = await readPage(this.prisma.db, this.cipher, grant.officeId, thread.id, query);
      return { thread, ...page };
    });
  }

  async send(
    clientUserId: string,
    fileId: string,
    body: string,
    client: ClientInfo,
  ): Promise<PortalMessage> {
    return this.withFile(clientUserId, fileId, async (grant) => {
      const { officeId } = grant;
      const now = new Date();
      const { row, threadId, due, responsibleLawyerId } = await this.uow.run(async (tx) => {
        // Serialises writes on the file (and the thread's creation); deleted → 404, archived → BIZ-007.
        const file = await lockFile(tx, officeId, fileId);
        // Re-checked under the lock: the client may have been unlinked from the file since the request began.
        const linked = await tx.fileClient.count({ where: { fileId, clientId: grant.clientId } });
        if (linked === 0) throw new ResourceNotFoundException();
        // After the lock: ids (UUID v7) follow the order the file's writes commit in.
        const id = uuidV7();
        const thread =
          (await tx.portalThread.findFirst({
            where: { fileId, clientUserId },
            select: { id: true, status: true, officeNotifiedAt: true },
          })) ??
          (await tx.portalThread.create({
            data: { officeId, fileId, clientId: grant.clientId, clientUserId, lastMessageAt: now },
            select: { id: true, status: true, officeNotifiedAt: true },
          }));
        if (thread.status === 'CLOSED') {
          throw new BusinessRuleException('BIZ-030', 'The conversation is closed');
        }
        const previous = await tx.portalMessage.findFirst({
          where: { threadId: thread.id },
          orderBy: { id: 'desc' },
          select: { senderUserId: true },
        });
        const created = await tx.portalMessage.create({
          data: {
            id,
            officeId,
            threadId: thread.id,
            senderClientUserId: clientUserId,
            body: this.cipher.encrypt(body, CipherContexts.portalMessage(officeId, thread.id, id)),
          },
          select: MESSAGE_SELECT,
        });
        // Writing is reading: the office's messages before this one are seen.
        await tx.portalMessage.updateMany({
          where: { threadId: thread.id, senderUserId: { not: null }, readAt: null },
          data: { readAt: now },
        });
        const isDue = dueForNotice(thread.officeNotifiedAt, now);
        await tx.portalThread.updateMany({
          where: { id: thread.id },
          // The client answered: its side's next office message is news again (the window restarts).
          data: {
            lastMessageAt: now,
            clientNotifiedAt: null,
            ...(isDue ? { officeNotifiedAt: now } : {}),
          },
        });
        if (!previous || previous.senderUserId !== null) {
          await this.timeline.record(tx, {
            fileId,
            eventType: 'CLIENT_MESSAGE',
            sourceType: 'PortalThread',
            sourceId: thread.id,
            actorId: null,
          });
        }
        await tx.auditLog.create({
          data: {
            ...auditRow(
              {
                officeId,
                userId: null,
                entityType: 'PortalMessage',
                entityId: id,
                action: 'CREATE',
                // The text is never audited (nor logged): the encrypted message is the record.
                newValues: { threadId: thread.id, fileId, length: body.length },
              },
              client,
            ),
            clientUserId,
          },
        });
        return {
          row: created,
          threadId: thread.id,
          due: isDue,
          responsibleLawyerId: file.responsibleLawyerId,
        };
      });
      await this.notifier.clientWrote(
        { threadId, fileId, messageId: row.id },
        responsibleLawyerId,
        due,
      );
      return toMessage(this.cipher, officeId, row);
    });
  }

  /** Marks the office's unread messages of the client's conversation on the file read. */
  async read(clientUserId: string, fileId: string): Promise<PortalReadResult> {
    return this.withFile(clientUserId, fileId, async () => {
      const { count } = await this.prisma.db.portalMessage.updateMany({
        where: {
          thread: { fileId, clientUserId },
          senderUserId: { not: null },
          readAt: null,
        },
        data: { readAt: new Date() },
      });
      return { count };
    });
  }

  /** Office messages the account has not read, on the files it still reaches, over every office it may enter. */
  async unreadCount(clientUserId: string): Promise<PortalUnreadCount> {
    let count = 0;
    for (const grant of await this.accounts.offices(clientUserId)) {
      count += await this.inOffice(grant, () =>
        this.prisma.db.portalMessage.count({
          where: {
            senderUserId: { not: null },
            readAt: null,
            thread: { clientUserId, file: clientFiles(grant.clientId) },
          },
        }),
      );
    }
    return { count };
  }

  /** Runs `work` in the office of the grant whose client the file belongs to; none → 404. */
  private async withFile<T>(
    clientUserId: string,
    fileId: string,
    work: (grant: PortalOfficeAccess) => Promise<T>,
  ): Promise<T> {
    for (const grant of await this.accounts.offices(clientUserId)) {
      const result = await this.inOffice(grant, async () => {
        const reached = await this.prisma.db.legalFile.count({
          where: { id: fileId, ...clientFiles(grant.clientId) },
        });
        return reached > 0 ? { value: await work(grant) } : null;
      });
      if (result) return result.value;
    }
    throw new ResourceNotFoundException();
  }

  private inOffice<T>(grant: PortalOfficeAccess, work: () => Promise<T>): Promise<T> {
    return this.tenants.run({ officeId: grant.officeId as OfficeId }, work);
  }
}
