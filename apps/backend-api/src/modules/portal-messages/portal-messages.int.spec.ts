import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type {
  OfficePortalConversation,
  PortalConversation,
  PortalFileDetail,
  PortalInvitation,
  PortalMessage,
  PortalSession,
  PortalThreadSummary,
} from '@nexlegtiq/shared-contracts';
import type { Role } from '@nexlegtiq/shared-types';
import request from 'supertest';

import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { hashOpaqueToken } from '../../common/auth/opaque-token';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { TENANT_MODELS } from '../../database/tenant-models';
import type { PrismaClient } from '../../generated/prisma/client';
import { bearerFor } from '../auth/auth.test-helper';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

type Delegate = { deleteMany(args: unknown): Promise<unknown> };
const dataOf = <T>(res: request.Response) => (res.body as { data: T }).data;
const codeOf = (res: request.Response) => (res.body as { error: { code: string } }).error.code;

/** Portal messaging (MVP-202, D-280) on real PostgreSQL: both realms, isolation, permissions, batching, closing. */
describe('portal messages (HTTP + PostgreSQL)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  let enqueue: jest.Mock;
  const officeIds: string[] = [];
  const emails: string[] = [];
  const savedEnv = { ...process.env };
  const http = () => request(app.getHttpServer());

  async function office() {
    const created = await raw.office.create({
      data: {
        name: `Messages ${randomUUID().slice(0, 4)}`,
        defaultLanguage: 'EN',
        settings: { create: {} },
        subscriptions: liveSubscription(),
      },
    });
    officeIds.push(created.id);
    const user = async (role: Role) => {
      const row = await raw.user.create({
        data: {
          officeId: created.id,
          fullName: `User ${role}`,
          email: `${role.toLowerCase()}-${randomUUID()}@example.test`,
          passwordHash: '!',
          role,
        },
      });
      return { userId: row.id, officeId: created.id, role };
    };
    const manager = await user('OFFICE_MANAGER');
    const client = (displayName: string) =>
      raw.client.create({ data: { officeId: created.id, clientType: 'INDIVIDUAL', displayName } });
    return {
      ...manager,
      clients: [await client('Layla Client'), await client('Other Client')] as const,
      user,
    };
  }
  type Office = Awaited<ReturnType<typeof office>>;

  async function file(o: Office, clientIds: string[]) {
    const row = await raw.legalFile.create({
      data: {
        officeId: o.officeId,
        fileNumber: `M-${randomUUID().slice(0, 8)}`,
        title: 'Lease dispute',
        fileType: 'LITIGATION',
        responsibleLawyerId: o.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    for (const [i, clientId] of clientIds.entries()) {
      await raw.fileClient.create({
        data: { officeId: o.officeId, fileId: row.id, clientId, isPrimary: i === 0 },
      });
    }
    return row;
  }

  async function portalUser(o: Office, clientId: string): Promise<string> {
    const email = `portal-${randomUUID()}@example.test`;
    emails.push(email);
    const created = await http()
      .post(`/api/v1/clients/${clientId}/portal-invitations`)
      .set(bearerFor(jwt, o))
      .send({ email })
      .expect(201);
    const token = randomUUID().replaceAll('-', '');
    await raw.clientInvitation.update({
      where: { id: dataOf<PortalInvitation>(created).id },
      data: { tokenHash: hashOpaqueToken(token) },
    });
    const accepted = await http()
      .post('/api/v1/portal/auth/accept-invite')
      .send({
        token,
        fullName: 'Layla',
        password: 'Correct-Horse-42',
        acceptTerms: true,
        acceptPrivacy: true,
      })
      .expect(201);
    return `Bearer ${dataOf<PortalSession>(accepted).accessToken}`;
  }

  const clientSend = (auth: string, fileId: string, body: string) =>
    http()
      .post(`/api/v1/portal/files/${fileId}/messages`)
      .set('Authorization', auth)
      .send({ body });
  const threadsOf = (who: { userId: string; officeId: string; role: string }, fileId: string) =>
    http().get(`/api/v1/cases/${fileId}/portal-threads`).set(bearerFor(jwt, who));
  /** The jobs queued since the last reset, by queue and name. */
  const queued = (queue: string, name?: string) =>
    enqueue.mock.calls.filter(([q, n]) => q === queue && (name === undefined || n === name));
  const templatesQueued = () =>
    queued(QUEUE.EMAIL, 'send-email').map(([, , data]) => (data as { template: string }).template);

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      JWT_PORTAL_SECRET: 'integration-only-portal-secret-0123456789abcdef',
      CLIENT_PORTAL_URL: 'http://localhost:4202',
      EMAIL_VERIFICATION_ENFORCED: 'false',
    });
    enqueue = jest.fn().mockResolvedValue(undefined);
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(QueueProducer)
      .useValue({ enqueue, remove: jest.fn() })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: test fixtures across offices.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);
  }, 60_000);

  afterAll(async () => {
    if (raw) {
      const where = { officeId: { in: officeIds } };
      for (const model of [...TENANT_MODELS].filter((name) => name !== 'User').reverse()) {
        const delegate = (raw as unknown as Record<string, Delegate>)[
          model.charAt(0).toLowerCase() + model.slice(1)
        ];
        await delegate?.deleteMany({ where });
      }
      await raw.user.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
      await raw.clientUser.deleteMany({ where: { email: { in: emails } } });
    }
    await app?.close();
    process.env = savedEnv;
  });

  it('should carry a conversation between the client and the office, encrypted, audited and batched', async () => {
    const o = await office();
    const f = await file(o, [o.clients[0].id]);
    const layla = await portalUser(o, o.clients[0].id);

    expect(
      dataOf<PortalConversation>(
        await http()
          .get(`/api/v1/portal/files/${f.id}/messages`)
          .set('Authorization', layla)
          .expect(200),
      ),
    ).toEqual({ thread: null, items: [], nextCursor: null });

    enqueue.mockClear();
    const first = dataOf<PortalMessage>(
      await clientSend(layla, f.id, 'متى الجلسة القادمة؟').expect(201),
    );
    expect(first).toMatchObject({ body: 'متى الجلسة القادمة؟', side: 'CLIENT', readAt: null });

    const stored = await raw.portalMessage.findUniqueOrThrow({ where: { id: first.id } });
    expect(stored.body).toMatch(/^v\d+:/);
    expect(stored.body).not.toContain('الجلسة');
    expect(
      app
        .get(FieldCipher)
        .decrypt(stored.body, CipherContexts.portalMessage(o.officeId, stored.threadId, first.id)),
    ).toBe('متى الجلسة القادمة؟');
    expect(
      await raw.auditLog.count({
        where: {
          entityType: 'PortalMessage',
          entityId: first.id,
          userId: null,
          clientUserId: { not: null },
        },
      }),
    ).toBe(1);
    const audit = await raw.auditLog.findFirstOrThrow({ where: { entityId: first.id } });
    expect(JSON.stringify(audit.newValues)).not.toContain('الجلسة');
    // The office is told once: an in-app notification and an email to the responsible lawyer.
    expect(queued(QUEUE.NOTIFICATION)).toHaveLength(1);
    expect(queued(QUEUE.NOTIFICATION)[0]?.[2]).toMatchObject({
      type: 'PORTAL_MESSAGE',
      userIds: [o.userId],
      params: { client: 'Layla Client', fileNumber: f.fileNumber },
    });
    expect(templatesQueued()).toEqual(['portal-message-office']);

    // A second message inside the window: no new notice, and the same turn on the timeline.
    enqueue.mockClear();
    await clientSend(layla, f.id, 'Second question').expect(201);
    expect(queued(QUEUE.NOTIFICATION)).toHaveLength(0);
    expect(templatesQueued()).toEqual([]);
    expect(
      await raw.caseTimelineEvent.count({ where: { fileId: f.id, eventType: 'CLIENT_MESSAGE' } }),
    ).toBe(1);

    const [thread] = dataOf<PortalThreadSummary[]>(await threadsOf(o, f.id).expect(200));
    expect(thread).toMatchObject({
      clientName: 'Layla Client',
      accountName: 'Layla',
      status: 'OPEN',
      unreadCount: 2,
    });
    const conversation = dataOf<OfficePortalConversation>(
      await http()
        .get(`/api/v1/cases/${f.id}/portal-threads/${thread?.id}/messages?limit=1`)
        .set(bearerFor(jwt, o))
        .expect(200),
    );
    expect(conversation.items.map((m) => m.body)).toEqual(['Second question']);
    expect(conversation.nextCursor).toBe(conversation.items[0]?.id);

    enqueue.mockClear();
    const reply = dataOf<PortalMessage>(
      await http()
        .post(`/api/v1/cases/${f.id}/portal-threads/${thread?.id}/messages`)
        .set(bearerFor(jwt, o))
        .send({ body: 'On the 12th.' })
        .expect(201),
    );
    expect(reply).toMatchObject({ side: 'OFFICE', senderName: 'User OFFICE_MANAGER' });
    // Answering read the client's messages; the client is emailed (without the text).
    expect(dataOf<PortalThreadSummary[]>(await threadsOf(o, f.id))[0]?.unreadCount).toBe(0);
    expect(templatesQueued()).toEqual(['portal-message-client']);
    const email = queued(QUEUE.EMAIL)[0]?.[2] as { locale: string; vars: Record<string, string> };
    expect(email.locale).toBe('EN');
    expect(JSON.stringify(email)).not.toContain('12th');
    expect(email.vars['link']).toBe(`http://localhost:4202/files/${f.id}?tab=messages`);

    const unread = await http()
      .get('/api/v1/portal/messages/unread-count')
      .set('Authorization', layla)
      .expect(200);
    expect(dataOf<{ count: number }>(unread).count).toBe(1);
    await http()
      .post(`/api/v1/portal/files/${f.id}/messages/read`)
      .set('Authorization', layla)
      .expect(200);
    expect(
      dataOf<{ count: number }>(
        await http().get('/api/v1/portal/messages/unread-count').set('Authorization', layla),
      ).count,
    ).toBe(0);

    // The client's next message after the office answered is a new turn on the timeline.
    await clientSend(layla, f.id, 'Thanks').expect(201);
    expect(
      await raw.caseTimelineEvent.count({ where: { fileId: f.id, eventType: 'CLIENT_MESSAGE' } }),
    ).toBe(2);
    const own = dataOf<PortalConversation>(
      await http().get(`/api/v1/portal/files/${f.id}/messages`).set('Authorization', layla),
    );
    expect(own.thread).toMatchObject({ id: thread?.id, status: 'OPEN' });
    expect(own.items.map((m) => m.side)).toEqual(['CLIENT', 'OFFICE', 'CLIENT', 'CLIENT']);
  }, 60_000);

  it('should keep every conversation to its own account, file and office (404 otherwise)', async () => {
    const o = await office();
    const other = await office();
    const shared = await file(o, [o.clients[0].id, o.clients[1].id]);
    const onlyOther = await file(o, [o.clients[1].id]);
    const layla = await portalUser(o, o.clients[0].id);
    const omar = await portalUser(o, o.clients[1].id);

    await clientSend(layla, shared.id, 'Private to Layla').expect(201);
    // Another account on the same file sees its own (empty) conversation, never Layla's.
    expect(
      dataOf<PortalConversation>(
        await http().get(`/api/v1/portal/files/${shared.id}/messages`).set('Authorization', omar),
      ),
    ).toEqual({ thread: null, items: [], nextCursor: null });
    // A file of another client of the office, and a file that does not exist, are 404.
    expect(codeOf(await clientSend(layla, onlyOther.id, 'Hi').expect(404))).toBe('RES-001');
    expect(codeOf(await clientSend(layla, randomUUID(), 'Hi').expect(404))).toBe('RES-001');
    // Without a portal token: refused.
    await http().get(`/api/v1/portal/files/${shared.id}/messages`).expect(401);

    const [thread] = dataOf<PortalThreadSummary[]>(await threadsOf(o, shared.id));
    // Another office: the file and its thread do not exist.
    expect(codeOf(await threadsOf(other, shared.id).expect(404))).toBe('RES-001');
    await http()
      .get(`/api/v1/cases/${shared.id}/portal-threads/${thread?.id}/messages`)
      .set(bearerFor(jwt, other))
      .expect(404);
    // The thread under another file of the same office: 404.
    await http()
      .post(`/api/v1/cases/${onlyOther.id}/portal-threads/${thread?.id}/messages`)
      .set(bearerFor(jwt, o))
      .send({ body: 'Wrong file' })
      .expect(404);
  }, 60_000);

  it('should hold the permission matrix and validate the message', async () => {
    const o = await office();
    const f = await file(o, [o.clients[0].id]);
    const layla = await portalUser(o, o.clients[0].id);
    await clientSend(layla, f.id, 'Hello').expect(201);

    const paralegal = await o.user('PARALEGAL');
    expect(codeOf(await threadsOf(paralegal, f.id).expect(403))).toBe('AUTH-100');
    const senior = await o.user('SENIOR_LAWYER');
    await threadsOf(senior, f.id).expect(200);

    expect(codeOf(await clientSend(layla, f.id, '   ').expect(400))).toBe('VAL-001');
    expect(codeOf(await clientSend(layla, f.id, 'x'.repeat(4001)).expect(400))).toBe('VAL-001');
    await clientSend(layla, f.id, 'x'.repeat(4000)).expect(201);
  }, 60_000);

  it('should close a conversation only once the file is closed, and refuse messages until it is reopened', async () => {
    const o = await office();
    const f = await file(o, [o.clients[0].id]);
    const layla = await portalUser(o, o.clients[0].id);
    await clientSend(layla, f.id, 'Hello').expect(201);
    const [thread] = dataOf<PortalThreadSummary[]>(await threadsOf(o, f.id));
    const path = `/api/v1/cases/${f.id}/portal-threads/${thread?.id}`;

    expect(codeOf(await http().post(`${path}/close`).set(bearerFor(jwt, o)).expect(422))).toBe(
      'BIZ-031',
    );
    await raw.legalFile.update({ where: { id: f.id }, data: { status: 'CLOSED' } });
    const closed = dataOf<PortalThreadSummary>(
      await http().post(`${path}/close`).set(bearerFor(jwt, o)).expect(200),
    );
    expect(closed.status).toBe('CLOSED');
    expect(closed.closedAt).not.toBeNull();

    expect(codeOf(await clientSend(layla, f.id, 'Still there?').expect(422))).toBe('BIZ-030');
    expect(
      codeOf(
        await http()
          .post(`${path}/messages`)
          .set(bearerFor(jwt, o))
          .send({ body: 'Closing remarks' })
          .expect(422),
      ),
    ).toBe('BIZ-030');
    // Reading stays possible.
    await http().get(`${path}/messages`).set(bearerFor(jwt, o)).expect(200);
    expect(codeOf(await http().post(`${path}/reopen`).set(bearerFor(jwt, o)).expect(422))).toBe(
      'BIZ-031',
    );

    await raw.legalFile.update({ where: { id: f.id }, data: { status: 'OPEN' } });
    await http().post(`${path}/reopen`).set(bearerFor(jwt, o)).expect(200);
    await clientSend(layla, f.id, 'Back again').expect(201);
  }, 60_000);

  it('should re-notify after the other side answered, keep the turn off the portal timeline, and stop with the grant', async () => {
    const o = await office();
    const f = await file(o, [o.clients[0].id]);
    const layla = await portalUser(o, o.clients[0].id);
    await clientSend(layla, f.id, 'First').expect(201);
    const [thread] = dataOf<PortalThreadSummary[]>(await threadsOf(o, f.id));
    const path = `/api/v1/cases/${f.id}/portal-threads/${thread?.id}`;
    await http()
      .post(`${path}/messages`)
      .set(bearerFor(jwt, o))
      .send({ body: 'Answer' })
      .expect(201);

    // The office answered, so the client's next message is a fresh notice inside the window.
    enqueue.mockClear();
    await clientSend(layla, f.id, 'Follow-up').expect(201);
    expect(queued(QUEUE.NOTIFICATION)).toHaveLength(1);

    // The client never sees its own message turns on the public timeline.
    const detail = dataOf<PortalFileDetail>(
      await http().get(`/api/v1/portal/files/${f.id}`).set('Authorization', layla).expect(200),
    );
    expect(detail.timeline.map((e) => e.eventType)).not.toContain('CLIENT_MESSAGE');

    // An archived file refuses new messages from both sides.
    await raw.legalFile.update({ where: { id: f.id }, data: { status: 'ARCHIVED' } });
    expect(codeOf(await clientSend(layla, f.id, 'Archived?').expect(422))).toBe('BIZ-007');
    expect(
      codeOf(
        await http()
          .post(`${path}/messages`)
          .set(bearerFor(jwt, o))
          .send({ body: 'x' })
          .expect(422),
      ),
    ).toBe('BIZ-007');
    await raw.legalFile.update({ where: { id: f.id }, data: { status: 'OPEN' } });

    // Once the portal grant is revoked: the client is refused (403, the portal guard), the office cannot write to it, and no email goes.
    await raw.clientPortalAccess.updateMany({
      where: { officeId: o.officeId },
      data: { revokedAt: new Date() },
    });
    await http()
      .get(`/api/v1/portal/files/${f.id}/messages`)
      .set('Authorization', layla)
      .expect(403);
    enqueue.mockClear();
    expect(
      codeOf(
        await http()
          .post(`${path}/messages`)
          .set(bearerFor(jwt, o))
          .send({ body: 'Hello?' })
          .expect(422),
      ),
    ).toBe('BIZ-030');
    expect(templatesQueued()).toEqual([]);
  }, 60_000);
});
