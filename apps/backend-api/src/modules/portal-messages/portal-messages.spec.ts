import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { dueForNotice, NOTIFY_WINDOW_MS, readPage, toMessage } from './conversation';
import { OfficePortalMessagesController } from './office-portal-messages.controller';
import { OfficePortalMessagesService } from './office-portal-messages.service';
import { PortalMessageNotifier } from './portal-message-notifier';
import { PortalMessagesController } from './portal-messages.controller';
import { PortalMessagesService } from './portal-messages.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import type { FieldCipher } from '../../common/crypto/field-cipher';
import type { MailService } from '../../common/mail/mail.service';
import { renderMail } from '../../common/mail/templates';
import type { RealtimePublisher } from '../../common/realtime/realtime.publisher';
import type { TenantRunner } from '../../common/tenancy/tenant-runner';
import type { AppConfig } from '../../config/app-config';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { CaseAccessService } from '../legal-files/case-access.service';
import type { NotificationService } from '../notifications/notification.service';
import type { PortalAccounts } from '../portal-auth/portal-accounts';
import type { TimelineService } from '../timeline/timeline.service';

const OFFICE = '01920000-0000-7000-8000-0000000000f1';
const FILE = '01920000-0000-7000-8000-000000000001';
const THREAD = '01920000-0000-7000-8000-000000000002';
const USER = '01920000-0000-7000-8000-0000000000a1';
const ACCOUNT = '01920000-0000-7000-8000-0000000000c1';
const CLIENT = '01920000-0000-7000-8000-0000000000c2';

const cipher = {
  encrypt: (plain: string) => `v1:${plain}`,
  decrypt: (stored: string) => stored.replace(/^v1:/, ''),
} as unknown as FieldCipher;

const message = (overrides: object = {}) => ({
  id: '01920000-0000-7000-8000-0000000000e1',
  threadId: THREAD,
  body: 'v1:Hello',
  readAt: null,
  createdAt: new Date('2026-12-06T10:00:00Z'),
  senderUserId: null,
  senderUser: null,
  senderClientUser: { fullName: 'Layla' },
  ...overrides,
});

const thread = (overrides: object = {}) => ({
  id: THREAD,
  clientId: CLIENT,
  status: 'OPEN',
  lastMessageAt: new Date('2026-12-06T10:00:00Z'),
  closedAt: null,
  client: { displayName: 'Layla Client' },
  clientUser: { fullName: 'Layla' },
  officeNotifiedAt: null,
  clientNotifiedAt: null,
  ...overrides,
});

function database(overrides: { thread?: object | null; fileStatus?: string } = {}) {
  const threadRow = overrides.thread === undefined ? thread() : overrides.thread;
  return {
    portalThread: {
      findMany: jest.fn().mockResolvedValue([thread()]),
      findFirst: jest.fn().mockResolvedValue(threadRow),
      findFirstOrThrow: jest.fn().mockResolvedValue(thread()),
      create: jest.fn().mockResolvedValue(thread()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    portalMessage: {
      findMany: jest.fn().mockResolvedValue([message()]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(({ data }) => message(data)),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      groupBy: jest.fn().mockResolvedValue([{ threadId: THREAD, _count: { _all: 3 } }]),
      count: jest.fn().mockResolvedValue(2),
    },
    legalFile: { count: jest.fn().mockResolvedValue(1) },
    fileClient: { count: jest.fn().mockResolvedValue(1) },
    clientPortalAccess: { count: jest.fn().mockResolvedValue(1) },
    auditLog: { create: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([
      {
        status: overrides.fileStatus ?? 'OPEN',
        deleted: false,
        responsibleLawyerId: USER,
        fileNumber: '2026-LIT-00001',
      },
    ]),
  };
}

function officeSetup(overrides: Parameters<typeof database>[0] = {}) {
  const db = database(overrides);
  const notifier = {
    officeWrote: jest.fn(),
    clientWrote: jest.fn(),
  };
  const audit = { log: jest.fn() };
  const access = { assertFileAccess: jest.fn() };
  const context: Partial<Record<keyof RequestContext, unknown>> = {
    officeId: OFFICE,
    userId: USER,
  };
  const service = new OfficePortalMessagesService(
    { get: (key: keyof RequestContext) => context[key] } as unknown as ClsService<RequestContext>,
    { db } as unknown as PrismaService,
    { run: (work: (tx: typeof db) => unknown) => work(db) } as unknown as UnitOfWork,
    access as unknown as CaseAccessService,
    cipher,
    audit as unknown as AuditService,
    notifier as unknown as PortalMessageNotifier,
  );
  return { service, db, notifier, audit, access, context };
}

const REQUEST = { ip: '1.2.3.4', userAgent: null, requestId: null };
const grant = { officeId: OFFICE, officeName: 'Office', clientId: CLIENT };

function portalSetup(overrides: Parameters<typeof database>[0] & { grants?: object[] } = {}) {
  const db = database(overrides);
  const notifier = {
    officeWrote: jest.fn(),
    clientWrote: jest.fn(),
  };
  const timeline = { record: jest.fn() };
  const service = new PortalMessagesService(
    {
      offices: jest.fn().mockResolvedValue(overrides.grants ?? [grant]),
    } as unknown as PortalAccounts,
    { run: (_ctx: unknown, work: () => unknown) => work() } as unknown as TenantRunner,
    { db } as unknown as PrismaService,
    { run: (work: (tx: typeof db) => unknown) => work(db) } as unknown as UnitOfWork,
    cipher,
    timeline as unknown as TimelineService,
    notifier as unknown as PortalMessageNotifier,
  );
  return { service, db, notifier, timeline };
}

describe('portal conversation helpers (D-280)', () => {
  it('should notify when never told or once the 15-minute window has passed', () => {
    const now = new Date('2026-12-06T10:00:00Z');
    expect(dueForNotice(null, now)).toBe(true);
    expect(dueForNotice(new Date(now.getTime() - NOTIFY_WINDOW_MS + 1), now)).toBe(false);
    expect(dueForNotice(new Date(now.getTime() - NOTIFY_WINDOW_MS), now)).toBe(true);
  });

  it('should present both sides and page newest first by cursor', async () => {
    const office = toMessage(
      cipher,
      OFFICE,
      message({ senderUserId: USER, senderUser: { fullName: 'Omar' }, senderClientUser: null }),
    );
    expect(office).toMatchObject({ side: 'OFFICE', senderName: 'Omar', body: 'Hello' });
    expect(
      toMessage(cipher, OFFICE, message({ senderClientUser: null, readAt: new Date(0) })),
    ).toMatchObject({ side: 'CLIENT', senderName: '', readAt: '1970-01-01T00:00:00.000Z' });

    const db = database();
    db.portalMessage.findMany.mockResolvedValue([message({ id: 'a' }), message({ id: 'b' })]);
    const page = await readPage(db as never, cipher, OFFICE, THREAD, { cursor: 'z', limit: 1 });
    expect(page.nextCursor).toBe('a');
    expect(db.portalMessage.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { threadId: THREAD, id: { lt: 'z' } },
      take: 2,
    });
    const last = await readPage(db as never, cipher, OFFICE, THREAD, { limit: 5 });
    expect(last.nextCursor).toBeNull();
  });

  it('should render both emails without any message text', () => {
    const office = renderMail(
      'portal-message-office',
      'AR',
      { name: 'Omar', client: 'Layla', fileNumber: '2026-LIT-1', link: 'https://a.test/x' },
      'https://a.test',
    );
    expect(office.subject).toContain('Layla');
    const client = renderMail(
      'portal-message-client',
      'EN',
      { name: 'Layla', officeName: 'Office', fileNumber: '2026-LIT-1', link: 'https://p.test/x' },
      'https://a.test',
    );
    expect(client.text).toContain('https://p.test/x');
  });
});

describe('OfficePortalMessagesService (D-280)', () => {
  it('should list the threads with their unread counts', async () => {
    const { service, access } = officeSetup();
    const [summary] = await service.threads(FILE);
    expect(access.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(summary).toMatchObject({ id: THREAD, unreadCount: 3, accountName: 'Layla' });
    const empty = officeSetup();
    empty.db.portalThread.findMany.mockResolvedValue([]);
    await expect(empty.service.threads(FILE)).resolves.toEqual([]);
    expect(empty.db.portalMessage.groupBy).not.toHaveBeenCalled();
  });

  it('should show a closed thread with nothing unread', async () => {
    const closedAt = new Date('2026-12-07T10:00:00Z');
    const { service, db } = officeSetup({ thread: thread({ status: 'CLOSED', closedAt }) });
    db.portalMessage.groupBy.mockResolvedValue([]);
    const { thread: summary } = await service.conversation(FILE, THREAD, { limit: 30 });
    expect(summary).toMatchObject({ unreadCount: 0, closedAt: closedAt.toISOString() });
    await expect(service.threads(FILE)).resolves.toMatchObject([{ unreadCount: 0 }]);
  });

  it('should read a conversation and 404 a thread of another file', async () => {
    const { service } = officeSetup();
    const page = await service.conversation(FILE, THREAD, { limit: 30 });
    expect(page.items[0]?.body).toBe('Hello');
    const missing = officeSetup({ thread: null });
    await expect(missing.service.conversation(FILE, THREAD, { limit: 30 })).rejects.toMatchObject({
      code: 'RES-001',
    });
  });

  it('should send encrypted, read the client messages, audit without text and notify when due', async () => {
    const { service, db, notifier, audit } = officeSetup();
    const sent = await service.send(FILE, THREAD, 'On the 12th');
    expect(sent).toMatchObject({ side: 'OFFICE', body: 'On the 12th' });
    expect(db.portalMessage.create.mock.calls[0]?.[0].data.body).toBe('v1:On the 12th');
    expect(db.portalMessage.updateMany).toHaveBeenCalled();
    expect(audit.log.mock.calls[0]?.[1].newValues).toEqual({
      threadId: THREAD,
      fileId: FILE,
      length: 11,
    });
    expect(notifier.officeWrote).toHaveBeenCalledWith(expect.anything(), USER, true);

    const recent = officeSetup();
    recent.db.portalThread.findFirst.mockResolvedValue(thread({ clientNotifiedAt: new Date() }));
    await recent.service.send(FILE, THREAD, 'Again');
    expect(recent.notifier.officeWrote).toHaveBeenCalledWith(expect.anything(), USER, false);
  });

  it('should refuse a closed thread, one the client no longer reads, or a missing one', async () => {
    const { service } = officeSetup({ thread: thread({ status: 'CLOSED' }) });
    await expect(service.send(FILE, THREAD, 'x')).rejects.toMatchObject({ code: 'BIZ-032' });
    const revoked = officeSetup();
    revoked.db.clientPortalAccess.count.mockResolvedValue(0);
    await expect(revoked.service.send(FILE, THREAD, 'x')).rejects.toMatchObject({
      code: 'BIZ-032',
    });
    const unlinked = officeSetup();
    unlinked.db.fileClient.count.mockResolvedValue(0);
    await expect(unlinked.service.send(FILE, THREAD, 'x')).rejects.toMatchObject({
      code: 'BIZ-032',
    });
    const missing = officeSetup({ thread: null });
    await expect(missing.service.send(FILE, THREAD, 'x')).rejects.toMatchObject({
      code: 'RES-001',
    });
  });

  it('should mark read', async () => {
    const { service } = officeSetup();
    await expect(service.read(FILE, THREAD)).resolves.toEqual({ count: 2 });
  });

  it('should close only an ended file, reopen only an open one, and change nothing twice', async () => {
    await expect(officeSetup().service.close(FILE, THREAD)).rejects.toMatchObject({
      code: 'BIZ-033',
    });
    const closedFile = officeSetup({ fileStatus: 'CLOSED' });
    await closedFile.service.close(FILE, THREAD);
    expect(closedFile.db.portalThread.updateMany.mock.calls[0]?.[0].data).toMatchObject({
      status: 'CLOSED',
      closedById: USER,
    });
    expect(closedFile.audit.log).toHaveBeenCalled();

    const already = officeSetup({ fileStatus: 'ARCHIVED', thread: thread({ status: 'CLOSED' }) });
    await already.service.close(FILE, THREAD);
    expect(already.db.portalThread.updateMany).not.toHaveBeenCalled();
    await expect(already.service.reopen(FILE, THREAD)).rejects.toMatchObject({ code: 'BIZ-007' });
    await expect(
      officeSetup({ fileStatus: 'CLOSED' }).service.reopen(FILE, THREAD),
    ).rejects.toMatchObject({ code: 'BIZ-033' });

    const reopened = officeSetup({ thread: thread({ status: 'CLOSED' }) });
    await reopened.service.reopen(FILE, THREAD);
    expect(reopened.db.portalThread.updateMany.mock.calls[0]?.[0].data).toEqual({
      status: 'OPEN',
      closedAt: null,
      closedById: null,
    });

    const gone = officeSetup();
    gone.db.$queryRaw.mockResolvedValue([]);
    await expect(gone.service.close(FILE, THREAD)).rejects.toMatchObject({ code: 'RES-001' });
  });

  it('should fail loudly without an office caller', async () => {
    const { service, context } = officeSetup();
    delete context.userId;
    await expect(service.send(FILE, THREAD, 'x')).rejects.toThrow('No office caller');
    delete context.officeId;
    await expect(service.conversation(FILE, THREAD, { limit: 1 })).rejects.toThrow(
      'No office caller',
    );
  });
});

describe('PortalMessagesService (D-280)', () => {
  it('should answer an empty conversation before the first message', async () => {
    const { service } = portalSetup({ thread: null });
    await expect(service.conversation(ACCOUNT, FILE, { limit: 30 })).resolves.toEqual({
      thread: null,
      items: [],
      nextCursor: null,
    });
    const existing = portalSetup();
    expect((await existing.service.conversation(ACCOUNT, FILE, { limit: 30 })).items).toHaveLength(
      1,
    );
  });

  it('should 404 a file no grant reaches', async () => {
    const { service, db } = portalSetup();
    db.legalFile.count.mockResolvedValue(0);
    await expect(service.read(ACCOUNT, FILE)).rejects.toMatchObject({ code: 'RES-001' });
    const none = portalSetup({ grants: [] });
    await expect(none.service.unreadCount(ACCOUNT)).resolves.toEqual({ count: 0 });
  });

  it('should find the file in the second office of an account with two', async () => {
    const { service, db } = portalSetup({ grants: [grant, { ...grant, officeId: 'o2' }] });
    db.legalFile.count.mockResolvedValueOnce(0);
    await expect(service.read(ACCOUNT, FILE)).resolves.toEqual({ count: 2 });
    expect(db.portalMessage.updateMany).toHaveBeenCalledTimes(1);
  });

  it('should create the thread on the first message, record the turn and tell the office', async () => {
    const { service, db, timeline, notifier } = portalSetup({ thread: null });
    await service.send(ACCOUNT, FILE, 'Hello', REQUEST);
    expect(db.portalThread.create.mock.calls[0]?.[0].data).toMatchObject({
      officeId: OFFICE,
      fileId: FILE,
      clientId: CLIENT,
      clientUserId: ACCOUNT,
    });
    expect(timeline.record).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ eventType: 'CLIENT_MESSAGE', actorId: null }),
    );
    expect(db.auditLog.create.mock.calls[0]?.[0].data).toMatchObject({ clientUserId: ACCOUNT });
    expect(notifier.clientWrote).toHaveBeenCalledWith(expect.anything(), USER, true);
    expect(db.portalThread.updateMany.mock.calls[0]?.[0].data).toMatchObject({
      clientNotifiedAt: null,
      officeNotifiedAt: expect.any(Date),
    });
  });

  it('should 404 a client unlinked from the file meanwhile', async () => {
    const { service, db } = portalSetup();
    db.fileClient.count.mockResolvedValue(0);
    await expect(service.send(ACCOUNT, FILE, 'x', REQUEST)).rejects.toMatchObject({
      code: 'RES-001',
    });
  });

  it('should keep a client run of messages as one turn and refuse a closed thread', async () => {
    const { service, db, timeline } = portalSetup({
      thread: thread({ officeNotifiedAt: new Date() }),
    });
    db.portalMessage.findFirst.mockResolvedValue({ senderUserId: null });
    await service.send(ACCOUNT, FILE, 'More', REQUEST);
    expect(timeline.record).not.toHaveBeenCalled();

    const closed = portalSetup({ thread: thread({ status: 'CLOSED' }) });
    await expect(closed.service.send(ACCOUNT, FILE, 'x', REQUEST)).rejects.toMatchObject({
      code: 'BIZ-032',
    });
  });

  it('should mark read and count unread over every office', async () => {
    const { service } = portalSetup({ grants: [grant, { ...grant, officeId: 'o2' }] });
    await expect(service.read(ACCOUNT, FILE)).resolves.toEqual({ count: 2 });
    await expect(service.unreadCount(ACCOUNT)).resolves.toEqual({ count: 4 });
  });
});

describe('PortalMessageNotifier (D-280)', () => {
  function notifierSetup(prefs: unknown = {}) {
    const db = {
      portalMessage: { findMany: jest.fn().mockResolvedValue([{ senderUserId: 'u2' }]) },
      user: {
        findMany: jest.fn().mockImplementation(({ select }: { select: { email?: true } }) =>
          select.email
            ? [
                {
                  id: USER,
                  email: 'omar@a.test',
                  fullName: 'Omar',
                  uiLanguage: 'AR',
                  notificationPrefs: prefs,
                },
              ]
            : [],
        ),
        // colleagueMay: u2 has left the firm's messaging roles (a paralegal now), the lawyer may.
        findFirst: jest.fn().mockImplementation(({ where }: { where: { id: string } }) => ({
          id: where.id,
          role: where.id === USER ? 'LAWYER' : 'PARALEGAL',
        })),
      },
      legalFile: { count: jest.fn().mockResolvedValue(1) },
      fileClient: { count: jest.fn().mockResolvedValue(1) },
      clientPortalAccess: { count: jest.fn().mockResolvedValue(1) },
      portalThread: {
        findFirstOrThrow: jest.fn().mockResolvedValue({
          clientId: CLIENT,
          clientUserId: ACCOUNT,
          fileId: FILE,
          client: { displayName: 'Layla Client' },
          file: { fileNumber: '2026-LIT-1' },
          clientUser: { email: 'layla@c.test', fullName: 'Layla', isActive: true },
          office: { name: 'Office', defaultLanguage: 'BILINGUAL' },
        }),
      },
    };
    const notifications = { notify: jest.fn() };
    const mail = { send: jest.fn() };
    const realtime = { toUsers: jest.fn() };
    const logger = { setContext: jest.fn(), warn: jest.fn() };
    const notifier = new PortalMessageNotifier(
      { db } as unknown as PrismaService,
      notifications as unknown as NotificationService,
      mail as unknown as MailService,
      realtime as unknown as RealtimePublisher,
      {
        mail: { officeAppUrl: 'https://app.test', clientPortalUrl: 'https://portal.test' },
      } as unknown as AppConfig,
      logger as unknown as PinoLogger,
    );
    return { notifier, db, notifications, mail, realtime, logger };
  }
  const ref = { threadId: THREAD, fileId: FILE, messageId: 'm1' };

  it('should find the responsible lawyer and the office writers who may message', async () => {
    const { notifier, db } = notifierSetup();
    await expect(notifier.officeRecipients(THREAD, FILE, USER)).resolves.toEqual([USER]);
    expect(db.user.findFirst).toHaveBeenCalledTimes(2);
  });

  it('should push, notify and email the office when due, and only push otherwise', async () => {
    const { notifier, notifications, mail, realtime } = notifierSetup();
    await notifier.clientWrote(ref, USER, true);
    expect(realtime.toUsers).toHaveBeenCalledWith([USER], 'portal.message', {
      threadId: THREAD,
      fileId: FILE,
    });
    expect(notifications.notify.mock.calls[0]?.[1]).toMatchObject({ type: 'PORTAL_MESSAGE' });
    expect(mail.send).toHaveBeenCalledWith(
      'omar@a.test',
      'portal-message-office',
      'AR',
      expect.objectContaining({ link: `https://app.test/cases/${FILE}?tab=messages` }),
      expect.anything(),
    );

    const quiet = notifierSetup();
    await quiet.notifier.clientWrote(ref, USER, false);
    expect(quiet.notifications.notify).not.toHaveBeenCalled();
    const optedOut = notifierSetup({ MESSAGES: { email: false } });
    await optedOut.notifier.clientWrote(ref, USER, true);
    expect(optedOut.mail.send).not.toHaveBeenCalled();
  });

  it('should notify and email nobody when no one in the office may message', async () => {
    const { notifier, db, notifications, mail, logger } = notifierSetup();
    db.user.findFirst.mockResolvedValue(null);
    await notifier.clientWrote(ref, USER, true);
    expect(notifications.notify).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('should email the client in English for an English office', async () => {
    const { notifier, db, mail } = notifierSetup();
    const row = await db.portalThread.findFirstOrThrow();
    db.portalThread.findFirstOrThrow.mockResolvedValue({
      ...row,
      office: { name: 'Office', defaultLanguage: 'EN' },
    });
    await notifier.officeWrote(ref, USER, true);
    expect(mail.send.mock.calls[0]?.[2]).toBe('EN');
  });

  it('should email the client in the office language when due, and swallow failures', async () => {
    const { notifier, mail, db, logger } = notifierSetup();
    await notifier.officeWrote(ref, USER, true);
    expect(mail.send).toHaveBeenCalledWith(
      'layla@c.test',
      'portal-message-client',
      'AR',
      expect.objectContaining({ link: `https://portal.test/files/${FILE}?tab=messages` }),
      { jobId: 'portal-message-email-m1' },
    );
    await notifier.officeWrote(ref, USER, false);
    expect(mail.send).toHaveBeenCalledTimes(1);

    db.portalThread.findFirstOrThrow.mockResolvedValue({
      clientUser: { email: 'x', fullName: 'x', isActive: false },
      file: { fileNumber: '1' },
      office: { name: 'O', defaultLanguage: 'EN' },
    });
    await notifier.officeWrote(ref, USER, true);
    expect(mail.send).toHaveBeenCalledTimes(1);

    db.portalThread.findFirstOrThrow.mockResolvedValue({
      clientId: 'c1',
      clientUserId: 'cu1',
      fileId: FILE,
      clientUser: { email: 'y', fullName: 'y', isActive: true },
      file: { fileNumber: '1' },
      office: { name: 'O', defaultLanguage: 'EN' },
    });
    db.clientPortalAccess.count.mockResolvedValueOnce(0);
    await notifier.officeWrote(ref, USER, true);
    expect(mail.send).toHaveBeenCalledTimes(1);

    db.portalThread.findFirstOrThrow.mockRejectedValue(new Error('down'));
    db.user.findMany.mockRejectedValue(new Error('down'));
    await notifier.officeWrote(ref, USER, true);
    await notifier.clientWrote(ref, USER, true);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});

describe('portal message controllers (D-280)', () => {
  it('should hand the portal account and the office caller to their services', async () => {
    const portal = {
      conversation: jest.fn(),
      send: jest.fn(),
      read: jest.fn(),
      unreadCount: jest.fn(),
    };
    const cls = {
      isActive: () => false,
      getId: () => 'r1',
    } as unknown as ClsService<RequestContext>;
    const controller = new PortalMessagesController(
      portal as unknown as PortalMessagesService,
      cls,
    );
    const req = { clientUserId: ACCOUNT, ip: '1.2.3.4', get: () => undefined } as never;
    await controller.conversation(FILE, { limit: 30 }, req);
    await controller.send(FILE, { body: 'Hi' }, req);
    await controller.read(FILE, req);
    await controller.unreadCount(req);
    expect(portal.send).toHaveBeenCalledWith(ACCOUNT, FILE, 'Hi', expect.anything());
    expect(() => controller.unreadCount({} as never)).toThrow('PortalAuthGuard did not run');

    const office = {
      threads: jest.fn(),
      conversation: jest.fn(),
      send: jest.fn(),
      read: jest.fn(),
      close: jest.fn(),
      reopen: jest.fn(),
    };
    const officeController = new OfficePortalMessagesController(
      office as unknown as OfficePortalMessagesService,
    );
    await officeController.threads(FILE);
    await officeController.conversation(FILE, THREAD, { limit: 30 });
    await officeController.send(FILE, THREAD, { body: 'Hi' });
    await officeController.read(FILE, THREAD);
    await officeController.close(FILE, THREAD);
    await officeController.reopen(FILE, THREAD);
    expect(office.send).toHaveBeenCalledWith(FILE, THREAD, 'Hi');
    expect(office.reopen).toHaveBeenCalledWith(FILE, THREAD);
  });
});
