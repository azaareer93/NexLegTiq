import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { clientStillReaches } from './conversation';
import { MailService } from '../../common/mail/mail.service';
import type { MailLocale } from '../../common/mail/templates';
import { RealtimePublisher } from '../../common/realtime/realtime.publisher';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import type { ScopedTransaction } from '../../database/unit-of-work';
import { CaseAccessService } from '../legal-files/case-access.service';
import { wants } from '../notifications/notification-preferences';
import { NotificationService } from '../notifications/notification.service';

export interface ThreadRef {
  readonly threadId: string;
  readonly fileId: string;
  readonly messageId: string;
}

/**
 * Tells the other side of a portal conversation (D-280), after the commit. The office side is the file's responsible lawyer
 * plus everyone of the office who has written in the thread, kept to active users who hold `message:portal`: a realtime
 * `portal.message` on every message; the in-app notification and the email only when the thread's batching window
 * allowed it (one per 15 minutes). The client gets an email in the office's language under the same rule. Emails never
 * carry the message text — only that there is one, and a link. Best effort: a failure is logged, the message stays sent.
 */
@Injectable()
export class PortalMessageNotifier {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly mail: MailService,
    private readonly realtime: RealtimePublisher,
    private readonly config: AppConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PortalMessageNotifier.name);
  }

  /**
   * The office people of a thread: the file's responsible lawyer and the office users who wrote in it, kept to those who
   * are active, hold `message:portal` and still see the file by their own scope (someone taken off a confidential file
   * hears nothing more of it).
   */
  async officeRecipients(
    threadId: string,
    fileId: string,
    responsibleLawyerId: string,
  ): Promise<string[]> {
    const writers = await this.prisma.db.portalMessage.findMany({
      where: { threadId, senderUserId: { not: null } },
      distinct: ['senderUserId'],
      select: { senderUserId: true },
    });
    const candidates = new Set([responsibleLawyerId]);
    for (const { senderUserId } of writers) if (senderUserId) candidates.add(senderUserId);
    const db = this.prisma.db as unknown as ScopedTransaction;
    const allowed = await Promise.all(
      [...candidates].map(async (id) =>
        (await CaseAccessService.colleagueMay(db, id, 'message:portal', fileId)) ? id : null,
      ),
    );
    return allowed.filter((id): id is string => id !== null);
  }

  /** A client wrote: realtime to the office people; when due, an in-app notification and an email to each who wants it. */
  async clientWrote(ref: ThreadRef, responsibleLawyerId: string, due: boolean): Promise<void> {
    try {
      const recipients = await this.officeRecipients(ref.threadId, ref.fileId, responsibleLawyerId);
      this.realtime.toUsers(recipients, 'portal.message', {
        threadId: ref.threadId,
        fileId: ref.fileId,
      });
      if (!due || recipients.length === 0) return;
      const thread = await this.prisma.db.portalThread.findFirstOrThrow({
        where: { id: ref.threadId },
        select: {
          client: { select: { displayName: true } },
          file: { select: { fileNumber: true } },
        },
      });
      const path = `/cases/${ref.fileId}?tab=messages`;
      await this.notifications.notify(
        recipients,
        {
          type: 'PORTAL_MESSAGE',
          titleKey: 'shell.notifications.portalMessage',
          params: {
            client: thread.client.displayName.slice(0, 200),
            fileNumber: thread.file.fileNumber,
          },
          link: path,
        },
        { jobId: `portal-message-${ref.messageId}` },
      );
      const users = await this.prisma.db.user.findMany({
        where: { id: { in: [...recipients] }, isActive: true },
        select: {
          id: true,
          email: true,
          fullName: true,
          uiLanguage: true,
          notificationPrefs: true,
        },
      });
      for (const user of users) {
        if (!wants(user.notificationPrefs, 'PORTAL_MESSAGE', 'email')) continue;
        await this.mail.send(
          user.email,
          'portal-message-office',
          user.uiLanguage,
          {
            name: user.fullName,
            client: thread.client.displayName.slice(0, 200),
            fileNumber: thread.file.fileNumber,
            link: `${this.config.mail.officeAppUrl}${path}`,
          },
          { jobId: `portal-message-email-${ref.messageId}-${user.id}` },
        );
      }
    } catch (error) {
      this.logger.warn({ err: error, threadId: ref.threadId }, 'Portal message notice not sent');
    }
  }

  /** The office wrote: realtime to the office people (other tabs, colleagues); when due, an email to the client. */
  async officeWrote(ref: ThreadRef, responsibleLawyerId: string, due: boolean): Promise<void> {
    try {
      const recipients = await this.officeRecipients(ref.threadId, ref.fileId, responsibleLawyerId);
      this.realtime.toUsers(recipients, 'portal.message', {
        threadId: ref.threadId,
        fileId: ref.fileId,
      });
      if (!due) return;
      const thread = await this.prisma.db.portalThread.findFirstOrThrow({
        where: { id: ref.threadId },
        select: {
          clientId: true,
          clientUserId: true,
          fileId: true,
          clientUser: { select: { email: true, fullName: true, isActive: true } },
          file: { select: { fileNumber: true } },
          office: { select: { name: true, defaultLanguage: true } },
        },
      });
      if (!thread.clientUser.isActive) return;
      if (!(await clientStillReaches(this.prisma.db, thread))) return;
      const locale: MailLocale = thread.office.defaultLanguage === 'EN' ? 'EN' : 'AR';
      await this.mail.send(
        thread.clientUser.email,
        'portal-message-client',
        locale,
        {
          name: thread.clientUser.fullName,
          officeName: thread.office.name.slice(0, 200),
          fileNumber: thread.file.fileNumber,
          link: `${this.config.mail.clientPortalUrl}/files/${ref.fileId}?tab=messages`,
        },
        { jobId: `portal-message-email-${ref.messageId}` },
      );
    } catch (error) {
      this.logger.warn({ err: error, threadId: ref.threadId }, 'Portal message notice not sent');
    }
  }
}
