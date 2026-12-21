import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Role } from '@nexlegtiq/shared-types';
import request from 'supertest';

import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import type { PrismaClient } from '../../generated/prisma/client';
import { bearerFor } from '../auth/auth.test-helper';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

const DAY_MS = 86_400_000;
const ME = '/api/v1/users/me/calendar-feed';

/** The calendar subscription (MVP-200, D-286) through HTTP on real PostgreSQL and Redis. */
describe('calendar feed (HTTP + PostgreSQL)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };
  const http = () => request(app.getHttpServer());

  async function seed(role: Role = 'LAWYER', officeId?: string) {
    const office =
      officeId ??
      (
        await raw.office.create({
          data: {
            name: 'Feed office',
            settings: { create: {} },
            subscriptions: liveSubscription(),
          },
        })
      ).id;
    if (!officeId) officeIds.push(office);
    const user = await raw.user.create({
      data: {
        officeId: office,
        fullName: 'Feed Lawyer',
        email: `feed-${randomUUID()}@example.test`,
        passwordHash: '!',
        role,
        uiLanguage: 'EN',
      },
    });
    return { userId: user.id, officeId: office, role };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;
  const as = (user: Seeded) => bearerFor(jwt, user);

  async function hearing(owner: Seeded, attending: Seeded, inDays = 2, extra: object = {}) {
    const file = await raw.legalFile.create({
      data: {
        officeId: owner.officeId,
        fileNumber: `FEED-${randomUUID().slice(0, 8)}`,
        title: 'Saleh v. Bank',
        fileType: 'LITIGATION',
        responsibleLawyerId: owner.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    const session = await raw.session.create({
      data: {
        officeId: owner.officeId,
        fileId: file.id,
        startsAt: new Date(Date.now() + inDays * DAY_MS),
        attendingLawyerId: attending.userId,
        createdById: owner.userId,
        reminderDays: [],
        ...extra,
      },
    });
    return { file, session };
  }

  const feed = (path: string) => http().get(path).buffer(true).parse(textParser);

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), { EMAIL_VERIFICATION_ENFORCED: 'false' });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: test fixtures.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);
  }, 60_000);

  afterAll(async () => {
    if (raw) {
      const where = { officeId: { in: officeIds } };
      await raw.calendarFeed.deleteMany({ where });
      await raw.task.deleteMany({ where });
      await raw.session.deleteMany({ where });
      await raw.fileClient.deleteMany({ where });
      await raw.client.deleteMany({ where });
      await raw.legalFile.deleteMany({ where });
      await raw.auditLog.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.officeSettings.deleteMany({ where });
      await raw.user.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
    }
    await app?.close();
    process.env = savedEnv;
  }, 60_000);

  it('should issue, serve, rotate and revoke a link, keeping only its hash, audited once a day', async () => {
    const me = await seed();
    const { session } = await hearing(me, me);
    expect((await http().get(ME).set(as(me)).expect(200)).body.data).toMatchObject({
      active: false,
    });

    const issued = await http().post(ME).set(as(me)).send({}).expect(201);
    const { path } = issued.body.data as { path: string };
    expect(path).toMatch(/^\/api\/v1\/ics\/[A-Za-z0-9_-]{43}\.ics$/);
    const token = path.slice('/api/v1/ics/'.length, -'.ics'.length);
    const stored = await raw.calendarFeed.findFirstOrThrow({ where: { userId: me.userId } });
    expect(stored.tokenHash).not.toContain(token);

    const first = await feed(path).expect(200);
    expect(first.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(first.body).toContain('BEGIN:VCALENDAR');
    expect(first.body).toContain(`UID:session-${session.id}@nexlegtiq`);
    // No client data by default: the file title names the parties.
    expect(first.body).not.toContain('Saleh');
    // Without the suffix works too (some apps strip it).
    await feed(`/api/v1/ics/${token}`).expect(200);
    const shown = (await http().get(ME).set(as(me)).expect(200)).body.data;
    expect(shown).toMatchObject({ active: true, lastFetchedAt: expect.any(String) });
    expect(shown).not.toHaveProperty('path');
    const views = await raw.auditLog.count({
      where: { entityType: 'CalendarFeed', entityId: stored.id, action: 'VIEW' },
    });
    expect(views).toBe(1);
    expect(
      (await raw.calendarFeed.findUniqueOrThrow({ where: { id: stored.id } })).fetchCount,
    ).toBe(2);

    const rotated = (await http().post(ME).set(as(me)).send({}).expect(201)).body.data
      .path as string;
    expect(rotated).not.toBe(path);
    await feed(path).expect(404);
    await feed(rotated).expect(200);

    await http().delete(ME).set(as(me)).expect(204);
    await feed(rotated).expect(404);
    await http().patch(ME).set(as(me)).send({ includeTasks: false }).expect(404);
    await http().delete(ME).set(as(me)).expect(204);
    const actions = await raw.auditLog.findMany({
      where: { entityType: 'CalendarFeed', entityId: stored.id, action: { not: 'VIEW' } },
      select: { action: true },
      orderBy: { occurredAt: 'asc' },
    });
    expect(actions.map((row) => row.action)).toEqual(['CREATE', 'UPDATE', 'DELETE']);
  });

  it('should hold only my visible hearings and open tasks, and client names only when opted in', async () => {
    // A senior lawyer sees every file of the office, yet the feed holds only the hearings they attend or are assigned.
    const me = await seed('SENIOR_LAWYER');
    const colleague = await seed('LAWYER', me.officeId);
    const mine = await hearing(me, me);
    const attendedForColleague = await hearing(colleague, me, 3);
    const notMine = await hearing(colleague, colleague, 4);
    const cancelled = await hearing(me, me, 5, { isCancelled: true });
    const client = await raw.client.create({
      data: { officeId: me.officeId, clientType: 'INDIVIDUAL', displayName: 'Rami Saleh' },
    });
    await raw.fileClient.create({
      data: { officeId: me.officeId, fileId: mine.file.id, clientId: client.id, isPrimary: true },
    });
    const task = await raw.task.create({
      data: {
        officeId: me.officeId,
        title: 'File the brief',
        dueDate: new Date(Date.now() + 2 * DAY_MS),
        assignedToId: me.userId,
        createdById: me.userId,
      },
    });
    const done = await raw.task.create({
      data: {
        officeId: me.officeId,
        title: 'Old task',
        dueDate: new Date(Date.now() + 2 * DAY_MS),
        status: 'DONE',
        completedAt: new Date(),
        assignedToId: me.userId,
        createdById: me.userId,
      },
    });

    const path = (await http().post(ME).set(as(me)).send({}).expect(201)).body.data.path as string;
    const body = (await feed(path).expect(200)).body as string;
    expect(body).toContain(`session-${mine.session.id}@`);
    // A hearing I attend on a colleague's file is mine; my colleague's own hearing is not.
    expect(body).toContain(`session-${attendedForColleague.session.id}@`);
    expect(body).not.toContain(`session-${notMine.session.id}@`);
    expect(body).not.toContain(`session-${cancelled.session.id}@`);
    expect(body).toContain(`task-${task.id}@`);
    expect(body).not.toContain(`task-${done.id}@`);
    expect(body).not.toContain('Rami Saleh');
    // My colleague (assigned files only) gets their own hearing, never mine.
    const theirPath = (await http().post(ME).set(as(colleague)).send({}).expect(201)).body.data
      .path as string;
    const theirs = (await feed(theirPath).expect(200)).body as string;
    expect(theirs).toContain(`session-${notMine.session.id}@`);
    expect(theirs).not.toContain(`session-${mine.session.id}@`);

    // A change drops the cached body: the opt-ins show at once.
    await http()
      .patch(ME)
      .set(as(me))
      .send({ includeTasks: false, includeClientNames: true })
      .expect(200);
    const opted = (await feed(path).expect(200)).body as string;
    expect(opted).toContain('Rami Saleh');
    expect(opted).not.toContain(`task-${task.id}@`);
  });

  it('should 404 the feed of a deactivated user and keep each office to its own feeds', async () => {
    const me = await seed();
    const path = (await http().post(ME).set(as(me)).send({}).expect(201)).body.data.path as string;
    const outsider = await seed('OFFICE_MANAGER');
    const theirs = await hearing(outsider, outsider);
    // The outsider sees no feed of mine and revoking theirs leaves mine alone.
    expect((await http().get(ME).set(as(outsider)).expect(200)).body.data.active).toBe(false);
    await http().delete(ME).set(as(outsider)).expect(204);
    const body = (await feed(path).expect(200)).body as string;
    expect(body).not.toContain(theirs.session.id);

    await raw.user.update({ where: { id: me.userId }, data: { isActive: false } });
    await feed(path).expect(404);
  });

  it('should 404 a malformed token without touching the database', async () => {
    await feed('/api/v1/ics/not-a-token.ics').expect(404);
  });
});

/** supertest reads text/calendar as a stream; collect it as text. */
function textParser(
  res: NodeJS.ReadableStream & { setEncoding(e: string): void },
  done: (err: Error | null, body: string) => void,
) {
  let text = '';
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => (text += chunk));
  res.on('end', () => done(null, text));
}
