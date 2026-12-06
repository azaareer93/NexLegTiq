import { Injectable } from '@nestjs/common';
import type {
  OfficePortalConversation,
  PortalMessage,
  PortalMessageQuery,
  PortalReadResult,
  PortalThreadSummary,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import {
  clientStillReaches,
  dueForNotice,
  MESSAGE_SELECT,
  readPage,
  toMessage,
} from './conversation';
import { PortalMessageNotifier } from './portal-message-notifier';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';
import { lockFile } from '../file-participants/file-lock';
import { CaseAccessService } from '../legal-files/case-access.service';

const THREAD_SELECT = {
  id: true,
  clientId: true,
  status: true,
  lastMessageAt: true,
  closedAt: true,
  client: { select: { displayName: true } },
  clientUser: { select: { fullName: true } },
} as const satisfies Prisma.PortalThreadSelect;
type ThreadRow = Prisma.PortalThreadGetPayload<{ select: typeof THREAD_SELECT }>;

/** A thread closes once its file has ended (closed or archived) and reopens only while the file is open again. */
function assertMayBecome(status: 'OPEN' | 'CLOSED', fileStatus: string): void {
  const fileEnded = fileStatus === 'CLOSED' || fileStatus === 'ARCHIVED';
  if (status === 'CLOSED' && !fileEnded) {
    throw new BusinessRuleException('BIZ-031', 'Close the file before its conversations');
  }
  if (status === 'OPEN' && fileStatus === 'ARCHIVED') {
    throw new BusinessRuleException('BIZ-007', 'The file is archived and read-only');
  }
  if (status === 'OPEN' && fileEnded) {
    throw new BusinessRuleException('BIZ-031', 'Reopen the file before its conversations');
  }
}

/** shortcut: no paging — a file has one conversation per portal account of its clients; page when one passes this. */
const MAX_THREADS = 100;

/**
 * The office side of portal messaging (MVP-202, D-280): everyone with `message:portal` who sees the file reads its
 * conversations and answers them; a thread of another file or office is 404. Answers need the file open to contributions
 * (an archived file is read-only, BIZ-007) and the thread open (BIZ-030). Replying marks the client's messages read.
 * A thread is closed once the file is closed or archived (else BIZ-031) and reopened while the file is open again.
 */
@Injectable()
export class OfficePortalMessagesService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly access: CaseAccessService,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly notifier: PortalMessageNotifier,
  ) {}

  async threads(fileId: string): Promise<PortalThreadSummary[]> {
    await this.access.assertFileAccess(fileId, 'read');
    const rows = await this.prisma.db.portalThread.findMany({
      where: { fileId },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: MAX_THREADS,
      select: THREAD_SELECT,
    });
    const unread = await this.unreadByThread(rows.map((r) => r.id));
    return rows.map((row) => this.toSummary(row, unread.get(row.id) ?? 0));
  }

  async conversation(
    fileId: string,
    threadId: string,
    query: PortalMessageQuery,
  ): Promise<OfficePortalConversation> {
    await this.access.assertFileAccess(fileId, 'read');
    const thread = await this.thread(this.prisma.db, fileId, threadId);
    const unread = await this.unreadByThread([thread.id]);
    const page = await readPage(this.prisma.db, this.cipher, this.officeId(), thread.id, query);
    return { thread: this.toSummary(thread, unread.get(thread.id) ?? 0), ...page };
  }

  async send(fileId: string, threadId: string, body: string): Promise<PortalMessage> {
    await this.access.assertFileAccess(fileId, 'contribute');
    const officeId = this.officeId();
    const userId = this.userId();
    const now = new Date();
    const { row, due, responsibleLawyerId } = await this.uow.run(async (tx) => {
      const file = await lockFile(tx, officeId, fileId);
      const thread = await tx.portalThread.findFirst({
        where: { id: threadId, fileId },
        select: { status: true, clientId: true, clientUserId: true, clientNotifiedAt: true },
      });
      if (!thread) throw new ResourceNotFoundException();
      // A closed thread, or one whose client can no longer read it (access revoked, unlinked from the file).
      if (thread.status === 'CLOSED' || !(await clientStillReaches(tx, { ...thread, fileId }))) {
        throw new BusinessRuleException('BIZ-030', 'The conversation is closed');
      }
      // After the lock: ids (UUID v7) follow the order the file's writes commit in.
      const id = uuidV7();
      const created = await tx.portalMessage.create({
        data: {
          id,
          officeId,
          threadId,
          senderUserId: userId,
          body: this.cipher.encrypt(body, CipherContexts.portalMessage(officeId, threadId, id)),
        },
        select: MESSAGE_SELECT,
      });
      // Answering is reading: the client's messages before this one are seen.
      await tx.portalMessage.updateMany({
        where: { threadId, senderClientUserId: { not: null }, readAt: null },
        data: { readAt: now },
      });
      const isDue = dueForNotice(thread.clientNotifiedAt, now);
      await tx.portalThread.updateMany({
        where: { id: threadId },
        // The office answered: its side's next client message is news again (the window restarts).
        data: {
          lastMessageAt: now,
          officeNotifiedAt: null,
          ...(isDue ? { clientNotifiedAt: now } : {}),
        },
      });
      await this.audit.log(tx, {
        entityType: 'PortalMessage',
        entityId: id,
        action: 'CREATE',
        // The text is never audited (nor logged): the encrypted message is the record.
        newValues: { threadId, fileId, length: body.length },
      });
      return { row: created, due: isDue, responsibleLawyerId: file.responsibleLawyerId };
    });
    await this.notifier.officeWrote(
      { threadId, fileId, messageId: row.id },
      responsibleLawyerId,
      due,
    );
    return toMessage(this.cipher, officeId, row);
  }

  /** Marks the client's unread messages of the thread read: a "seen" mark, allowed on closed threads and archived files. */
  async read(fileId: string, threadId: string): Promise<PortalReadResult> {
    await this.access.assertFileAccess(fileId, 'read');
    await this.thread(this.prisma.db, fileId, threadId);
    const { count } = await this.prisma.db.portalMessage.updateMany({
      where: { threadId, senderClientUserId: { not: null }, readAt: null },
      data: { readAt: new Date() },
    });
    return { count };
  }

  async close(fileId: string, threadId: string): Promise<PortalThreadSummary> {
    return this.setStatus(fileId, threadId, 'CLOSED');
  }

  async reopen(fileId: string, threadId: string): Promise<PortalThreadSummary> {
    return this.setStatus(fileId, threadId, 'OPEN');
  }

  private async setStatus(
    fileId: string,
    threadId: string,
    status: 'OPEN' | 'CLOSED',
  ): Promise<PortalThreadSummary> {
    await this.access.assertFileAccess(fileId, 'read');
    const officeId = this.officeId();
    const userId = this.userId();
    const row = await this.uow.run(async (tx) => {
      const [file] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM legal_files
        WHERE id = ${fileId}::uuid AND office_id = ${officeId}::uuid AND deleted_at IS NULL
        FOR NO KEY UPDATE`;
      if (!file) throw new ResourceNotFoundException();
      assertMayBecome(status, file.status);
      const before = await this.thread(tx, fileId, threadId);
      if (before.status === status) return before;
      await tx.portalThread.updateMany({
        where: { id: threadId },
        data:
          status === 'CLOSED'
            ? { status, closedAt: new Date(), closedById: userId }
            : { status, closedAt: null, closedById: null },
      });
      await this.audit.log(tx, {
        entityType: 'PortalThread',
        entityId: threadId,
        action: 'UPDATE',
        oldValues: { status: before.status },
        newValues: { status, fileId },
      });
      return this.thread(tx, fileId, threadId);
    });
    const unread = await this.unreadByThread([row.id]);
    return this.toSummary(row, unread.get(row.id) ?? 0);
  }

  /** The thread of this file; anything else (another file's, another office's, a malformed id) is 404. */
  private async thread(
    db: Pick<ScopedTransaction, 'portalThread'>,
    fileId: string,
    threadId: string,
  ): Promise<ThreadRow> {
    const row = await db.portalThread.findFirst({
      where: { id: threadId, fileId },
      select: THREAD_SELECT,
    });
    if (!row) throw new ResourceNotFoundException();
    return row;
  }

  private async unreadByThread(threadIds: readonly string[]): Promise<Map<string, number>> {
    if (threadIds.length === 0) return new Map();
    const groups = await this.prisma.db.portalMessage.groupBy({
      by: ['threadId'],
      where: { threadId: { in: [...threadIds] }, senderClientUserId: { not: null }, readAt: null },
      _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.threadId, g._count._all]));
  }

  private toSummary(row: ThreadRow, unreadCount: number): PortalThreadSummary {
    return {
      id: row.id,
      clientId: row.clientId,
      clientName: row.client.displayName,
      accountName: row.clientUser.fullName,
      status: row.status,
      lastMessageAt: row.lastMessageAt.toISOString(),
      unreadCount,
      closedAt: row.closedAt?.toISOString() ?? null,
    };
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office caller in the request context');
    return officeId;
  }

  private userId(): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No office caller in the request context');
    return userId;
  }
}
