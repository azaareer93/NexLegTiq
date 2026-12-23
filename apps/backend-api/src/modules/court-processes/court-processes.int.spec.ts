import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Jurisdiction, Role } from '@nexlegtiq/shared-types';
import request from 'supertest';

import { COURT_PROCESSES, seedCourtProcesses } from '../../../prisma/court-processes.seed';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { TENANT_MODELS } from '../../database/tenant-models';
import type { PrismaClient } from '../../generated/prisma/client';
import { bearerFor } from '../auth/auth.test-helper';
import { PasswordHasher } from '../auth/password-hasher';
import { totpCode, totpStep } from '../platform-auth/totp';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

type Delegate = { deleteMany(args: unknown): Promise<unknown> };
interface SeededUser {
  readonly userId: string;
  readonly officeId: string;
  readonly role: Role;
}
type Body<T = Record<string, unknown>> = { data: T; error?: { code: string } };
interface Process {
  id: string;
  isPlatform: boolean;
  steps: { id: string; nameEn: string }[];
}
interface Tracker {
  id: string;
  processId: string | null;
  currentStepId: string | null;
  steps: { id: string; completedOn: string | null; completedBy: { fullName: string } | null }[];
}

const PASSWORD = 'Admin-Correct-Horse-9';
const ORIGIN = 'http://localhost:4201';

/** MVP-192 / D-273 through HTTP on real PostgreSQL: the process library, its admin, and the tracker on a file. */
describe('court processes (HTTP + PostgreSQL)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  const savedEnv = { ...process.env };
  const officeIds: string[] = [];
  const platformIds: string[] = [];
  const tag = randomUUID().slice(0, 8);
  let adminId = '';
  let admin = { Authorization: '' };
  let manager: SeededUser;
  let trainee: SeededUser;
  let other: SeededUser;
  let courtId = '';

  const http = () => request(app.getHttpServer());
  const as = (user: SeededUser) => bearerFor(jwt, user);

  async function seedUser(officeId: string, role: Role): Promise<SeededUser> {
    const user = await raw.user.create({
      data: {
        officeId,
        fullName: `${role} ${tag}`,
        email: `processes-${randomUUID()}@example.test`,
        passwordHash: '!',
        role,
      },
    });
    return { userId: user.id, officeId, role };
  }

  async function seedOffice(jurisdiction: Jurisdiction): Promise<string> {
    const office = await raw.office.create({
      data: {
        name: `Processes ${jurisdiction}`,
        jurisdiction,
        settings: { create: {} },
        subscriptions: liveSubscription(),
      },
    });
    officeIds.push(office.id);
    return office.id;
  }

  async function fileOf(user: SeededUser, court: string | null): Promise<string> {
    const file = await raw.legalFile.create({
      data: {
        officeId: user.officeId,
        fileNumber: `CP-${randomUUID()}`,
        title: 'Process file',
        fileType: 'LITIGATION',
        responsibleLawyerId: user.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
        courtId: court,
      },
    });
    return file.id;
  }

  const step = (n: number, days: number) => ({
    nameAr: `مرحلة ${n}`,
    nameEn: `Step ${n} ${tag}`,
    typicalDurationDays: days,
  });

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      ADMIN_JWT_SECRET: 'integration-only-admin-secret-0123456789abcdef',
      ADMIN_IP_ALLOWLIST: '127.0.0.1, ::1',
      CORS_ORIGINS: ORIGIN,
      ADMIN_ORIGINS: ORIGIN,
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: fixtures across offices and the platform realm.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);

    const officeId = await seedOffice('PALESTINE');
    manager = await seedUser(officeId, 'OFFICE_MANAGER');
    trainee = await seedUser(officeId, 'TRAINEE');
    other = await seedUser(await seedOffice('PALESTINE'), 'OFFICE_MANAGER');
    courtId = (
      await raw.court.create({
        data: {
          jurisdiction: 'PALESTINE',
          courtType: 'FIRST_INSTANCE',
          nameAr: `بداية ${tag}`,
          nameEn: `First instance ${tag}`,
        },
      })
    ).id;

    const email = `processes-admin-${randomUUID()}@example.test`;
    adminId = (
      await raw.platformAdmin.create({
        data: { email, fullName: 'Admin', passwordHash: await new PasswordHasher().hash(PASSWORD) },
      })
    ).id;
    const enroll = await http()
      .post('/api/v1/admin/auth/enroll')
      .send({ email, password: PASSWORD })
      .expect(200);
    const confirmed = await http()
      .post('/api/v1/admin/auth/enroll/confirm')
      .send({
        email,
        password: PASSWORD,
        code: totpCode(enroll.body.data.secret as string, totpStep(new Date())),
      })
      .expect(201);
    admin = { Authorization: `Bearer ${confirmed.body.data.accessToken as string}` };
  }, 60_000);

  afterAll(async () => {
    if (raw) {
      const where = { officeId: { in: officeIds } };
      for (const model of [...TENANT_MODELS].filter((name) => name !== 'User').reverse()) {
        const name = model.charAt(0).toLowerCase() + model.slice(1);
        await (raw as unknown as Record<string, Delegate>)[name]?.deleteMany({ where });
      }
      await raw.localCourtProcess.deleteMany({ where });
      await raw.localCourtProcess.deleteMany({ where: { id: { in: platformIds } } });
      await raw.court.deleteMany({ where: { id: courtId } });
      await raw.user.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
      await raw.platformAuditLog.deleteMany({ where: { adminId } });
      await raw.platformSession.deleteMany({ where: { adminId } });
      await raw.platformRecoveryCode.deleteMany({ where: { adminId } });
      await raw.platformAdmin.deleteMany({ where: { id: adminId } });
    }
    await app?.close();
    process.env = savedEnv;
  });

  it('should let the platform admin manage processes and offices copy and edit their own', async () => {
    const body = {
      jurisdiction: 'PALESTINE',
      courtType: 'FIRST_INSTANCE',
      nameAr: `دعوى ${tag}`,
      nameEn: `Claim ${tag}`,
      steps: [step(1, 0), step(2, 10), step(3, 5)],
    };
    await http().post('/api/v1/admin/court-processes').send(body).expect(401);
    const created = (
      await http().post('/api/v1/admin/court-processes').set(admin).send(body).expect(201)
    ).body as Body<Process>;
    platformIds.push(created.data.id);
    expect(created.data).toMatchObject({ isPlatform: true });
    expect(created.data.steps).toHaveLength(3);
    await http()
      .post('/api/v1/admin/court-processes')
      .set(admin)
      .send({ ...body, fileType: 'NOT_A_TYPE' })
      .expect(400);
    const listed = (
      await http()
        .get('/api/v1/admin/court-processes?jurisdiction=PALESTINE&courtType=FIRST_INSTANCE')
        .set(admin)
        .expect(200)
    ).body as Body<Process[]>;
    expect(listed.data.map((p) => p.id)).toContain(created.data.id);
    expect(
      await raw.platformAuditLog.count({ where: { adminId, action: 'COURT_PROCESS_CREATED' } }),
    ).toBe(1);

    // Offices read it, never write it.
    const library = (await http().get('/api/v1/court-processes').set(as(trainee)).expect(200))
      .body as Body<Process[]>;
    expect(library.data.map((p) => p.id)).toContain(created.data.id);
    await http()
      .patch(`/api/v1/court-processes/${created.data.id}`)
      .set(as(manager))
      .send({ nameEn: 'Mine now' })
      .expect(403);
    await http()
      .post(`/api/v1/court-processes/${created.data.id}/copy`)
      .set(as(trainee))
      .expect(403);

    const copy = (
      await http()
        .post(`/api/v1/court-processes/${created.data.id}/copy`)
        .set(as(manager))
        .expect(201)
    ).body as Body<Process>;
    expect(copy.data.isPlatform).toBe(false);
    const edited = (
      await http()
        .patch(`/api/v1/court-processes/${copy.data.id}`)
        .set(as(manager))
        .send({ nameEn: `Our claim ${tag}`, steps: [...copy.data.steps, step(4, 3)] })
        .expect(200)
    ).body as Body<Process>;
    expect(edited.data.steps.slice(0, 3).map((s) => s.id)).toEqual(
      copy.data.steps.map((s) => s.id),
    );
    // Another office never sees the copy.
    await http().get(`/api/v1/court-processes/${copy.data.id}`).set(as(other)).expect(404);
    await http()
      .patch(`/api/v1/court-processes/${copy.data.id}`)
      .set(as(other))
      .send({ nameEn: 'Theirs' })
      .expect(404);
    await http().delete(`/api/v1/court-processes/${copy.data.id}`).set(as(other)).expect(404);
  });

  it('should track a process on a file, in order, with timeline, audit and the dashboard', async () => {
    const [platform] = platformIds;
    const fileId = await fileOf(manager, courtId);
    const fresh = (await http().get(`/api/v1/cases/${fileId}/process`).set(as(manager)).expect(200))
      .body as Body<{ tracker: null; suggestions: Process[] }>;
    expect(fresh.data.tracker).toBeNull();
    // The office's own copy first, then the platform rows (a seeded dev database adds its own platform rows).
    expect(fresh.data.suggestions[0]?.isPlatform).toBe(false);
    expect(fresh.data.suggestions.slice(1).every((p) => p.isPlatform)).toBe(true);
    expect(fresh.data.suggestions.map((p) => p.id)).toContain(platform);

    await http()
      .put(`/api/v1/cases/${fileId}/process`)
      .set(as(trainee))
      .send({ processId: platform })
      .expect(403);
    const started = (
      await http()
        .put(`/api/v1/cases/${fileId}/process`)
        .set(as(manager))
        .send({ processId: platform })
        .expect(200)
    ).body as Body<Tracker>;
    const [first, second] = started.data.steps.map((s) => s.id);
    expect(started.data.currentStepId).toBe(first);

    await http()
      .post(`/api/v1/cases/${fileId}/process/steps/${second}/complete`)
      .set(as(manager))
      .send({})
      .expect(422)
      .expect((res) => expect(res.body.error.code).toBe('BIZ-030'));
    const done = (
      await http()
        .post(`/api/v1/cases/${fileId}/process/steps/${first}/complete`)
        .set(as(manager))
        .send({ note: 'Registered' })
        .expect(200)
    ).body as Body<Tracker>;
    expect(done.data.currentStepId).toBe(second);
    expect(done.data.steps[0]?.completedBy?.fullName).toBe(`OFFICE_MANAGER ${tag}`);
    expect(
      await raw.caseTimelineEvent.count({
        where: { fileId, eventType: 'PROCESS_STEP_COMPLETED' },
      }),
    ).toBe(1);
    expect(
      await raw.auditLog.count({
        where: { entityType: 'FileProcessTracker', officeId: manager.officeId },
      }),
    ).toBe(2);

    // Under way: no replacing it until its steps are undone.
    await http()
      .put(`/api/v1/cases/${fileId}/process`)
      .set(as(manager))
      .send({ processId: platform })
      .expect(422)
      .expect((res) => expect(res.body.error.code).toBe('BIZ-031'));

    // Another office: the file does not exist for it.
    await http().get(`/api/v1/cases/${fileId}/process`).set(as(other)).expect(404);
    await http()
      .post(`/api/v1/cases/${fileId}/process/steps/${second}/complete`)
      .set(as(other))
      .send({})
      .expect(404);

    // The second step is due 10 days after the first: make it overdue and read the dashboard.
    await raw.fileProcessTracker.updateMany({
      where: { fileId },
      data: { nextDueOn: new Date('2026-01-01T00:00:00Z') },
    });
    const dashboard = (await http().get('/api/v1/dashboard').set(as(manager)).expect(200))
      .body as Body<{ overdueProcessSteps: { stepId: string; file: { id: string } }[] }>;
    expect(dashboard.data.overdueProcessSteps).toEqual([
      expect.objectContaining({ stepId: second, file: expect.objectContaining({ id: fileId }) }),
    ]);

    await http()
      .delete(`/api/v1/cases/${fileId}/process/steps/${second}/complete`)
      .set(as(manager))
      .expect(422);
    const undone = (
      await http()
        .delete(`/api/v1/cases/${fileId}/process/steps/${first}/complete`)
        .set(as(manager))
        .expect(200)
    ).body as Body<Tracker>;
    expect(undone.data.currentStepId).toBe(first);
    expect(
      await raw.caseTimelineEvent.count({ where: { fileId, eventType: 'PROCESS_STEP_UNDONE' } }),
    ).toBe(1);
  });

  it("should refuse another office's process, and keep the snapshot when the copy is deleted", async () => {
    const theirs = (
      await http().post(`/api/v1/court-processes/${platformIds[0]}/copy`).set(as(other)).expect(201)
    ).body as Body<Process>;
    const fileId = await fileOf(manager, null);
    await http()
      .put(`/api/v1/cases/${fileId}/process`)
      .set(as(manager))
      .send({ processId: theirs.data.id })
      .expect(400);

    const mine = (
      await http()
        .post(`/api/v1/court-processes/${platformIds[0]}/copy`)
        .set(as(manager))
        .expect(201)
    ).body as Body<Process>;
    await http()
      .put(`/api/v1/cases/${fileId}/process`)
      .set(as(manager))
      .send({ processId: mine.data.id })
      .expect(200);
    await http().delete(`/api/v1/court-processes/${mine.data.id}`).set(as(manager)).expect(204);
    const after = (await http().get(`/api/v1/cases/${fileId}/process`).set(as(manager)).expect(200))
      .body as Body<{ tracker: Tracker }>;
    expect(after.data.tracker.processId).toBeNull();
    expect(after.data.tracker.steps).toHaveLength(3);
  });

  it("should suggest only active processes of the file's country, court type and file type", async () => {
    const platform = async (data: Record<string, unknown>) => {
      const row = await raw.localCourtProcess.create({
        data: {
          jurisdiction: 'PALESTINE',
          courtType: 'FIRST_INSTANCE',
          nameAr: `أ ${tag}`,
          nameEn: `Fit ${tag}`,
          steps: [
            {
              id: randomUUID(),
              nameAr: 'أ',
              nameEn: 'A',
              description: null,
              typicalDurationDays: 1,
            },
          ],
          ...data,
        },
      });
      platformIds.push(row.id);
      return row.id;
    };
    const fits = await platform({ fileType: 'LITIGATION' });
    const otherCountry = await platform({ jurisdiction: 'JORDAN' });
    const otherCourt = await platform({ courtType: 'APPEAL' });
    const otherType = await platform({ fileType: 'RENTAL_AGREEMENT' });
    const retired = await platform({ isActive: false });
    const suggested = async (court: string | null) =>
      (
        (
          await http()
            .get(`/api/v1/cases/${await fileOf(manager, court)}/process`)
            .set(as(manager))
            .expect(200)
        ).body as Body<{ suggestions: Process[] }>
      ).data.suggestions.map((p) => p.id);

    const withCourt = await suggested(courtId);
    expect(withCourt).toContain(fits);
    for (const id of [otherCountry, otherCourt, otherType, retired]) {
      expect(withCourt).not.toContain(id);
    }
    // The other office's copies never show up.
    const theirs = await raw.localCourtProcess.findMany({ where: { officeId: other.officeId } });
    expect(theirs.length).toBeGreaterThan(0);
    for (const { id } of theirs) expect(withCourt).not.toContain(id);
    // No court on the file: every court type of the country.
    expect(await suggested(null)).toEqual(expect.arrayContaining([fits, otherCourt]));

    // Platform rows are read-only to offices; a deactivated one is gone for them.
    await http().delete(`/api/v1/court-processes/${fits}`).set(as(manager)).expect(403);
    await http().get(`/api/v1/court-processes/${retired}`).set(as(manager)).expect(404);
    await http().post(`/api/v1/court-processes/${retired}/copy`).set(as(manager)).expect(404);
    // The admin never reaches an office copy, nor accepts a process without steps.
    await http()
      .patch(`/api/v1/admin/court-processes/${theirs[0]?.id}`)
      .set(admin)
      .send({ isActive: false })
      .expect(404);
    await http()
      .post('/api/v1/admin/court-processes')
      .set(admin)
      .send({ jurisdiction: 'PALESTINE', courtType: 'APPEAL', nameAr: 'أ', nameEn: 'A', steps: [] })
      .expect(400);
  });

  it('should start a file under way on a past date, never a future one', async () => {
    const fileId = await fileOf(manager, courtId);
    const started = (
      await http()
        .put(`/api/v1/cases/${fileId}/process`)
        .set(as(manager))
        .send({ processId: platformIds[0], startedOn: '2025-01-15' })
        .expect(200)
    ).body as Body<Tracker & { startedOn: string }>;
    expect(started.data.startedOn).toBe('2025-01-15');
    const first = started.data.steps[0]?.id;
    await http()
      .post(`/api/v1/cases/${fileId}/process/steps/${first}/complete`)
      .set(as(manager))
      .send({ completedOn: '2025-01-20' })
      .expect(200);
    await http()
      .put(`/api/v1/cases/${await fileOf(manager, courtId)}/process`)
      .set(as(manager))
      .send({ processId: platformIds[0], startedOn: '2999-01-01' })
      .expect(400);
  });

  it('should seed missing processes once, hide drafts from offices and leave edits and office rows alone', async () => {
    await seedCourtProcesses(raw);
    const jordan = await seedUser(await seedOffice('JORDAN'), 'OFFICE_MANAGER');
    const own = await raw.localCourtProcess.create({
      data: {
        officeId: jordan.officeId,
        jurisdiction: 'JORDAN',
        courtType: 'CASSATION',
        nameAr: 'نسختنا',
        nameEn: 'Our copy',
        steps: [
          { id: randomUUID(), nameAr: 'أ', nameEn: 'A', description: null, typicalDurationDays: 1 },
        ],
      },
    });
    const before = await raw.localCourtProcess.findMany({ orderBy: { id: 'asc' } });
    expect(await seedCourtProcesses(raw)).toBe(0);
    expect(await raw.localCourtProcess.findMany({ orderBy: { id: 'asc' } })).toEqual(before);

    const drafts = COURT_PROCESSES.filter((process) => process.isDraft).map(({ id }) => id);
    const listed = (await http().get('/api/v1/court-processes').set(as(jordan)).expect(200))
      .body as Body<Process[]>;
    expect(listed.data.map(({ id }) => id)).toContain(own.id);
    // A lawyer may already have activated some on a shared dev database; only inactive ones must be hidden.
    const inactive = before.filter((row) => drafts.includes(row.id) && !row.isActive);
    expect(listed.data.filter(({ id }) => inactive.some((row) => row.id === id))).toEqual([]);
  });
});
