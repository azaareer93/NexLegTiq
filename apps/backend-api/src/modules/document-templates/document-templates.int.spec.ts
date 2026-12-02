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
import { PasswordHasher } from '../auth/password-hasher';
import { totpCode, totpStep } from '../platform-auth/totp';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

const PASSWORD = 'Admin-Correct-Horse-9';
const ORIGIN = 'http://localhost:4201';

interface SeededUser {
  readonly userId: string;
  readonly officeId: string;
  readonly role: Role;
}
interface Template {
  id: string;
  nameAr: string;
  body: string;
  isPlatform: boolean;
}
type Body<T = Record<string, unknown>> = {
  data: T;
  error?: { code: string; details?: { field: string; message: string; params?: object }[] };
};

/** MVP-188 (D-272) on real PostgreSQL: platform and office templates, visibility, read-only platform rows, isolation. */
describe('document templates (HTTP + PostgreSQL)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  const savedEnv = { ...process.env };
  const tag = randomUUID().slice(0, 8);
  const officeIds: string[] = [];
  let email = '';
  let adminId = '';
  let admin = { Authorization: '' };
  let manager: SeededUser;
  let senior: SeededUser;
  let lawyer: SeededUser;
  let trainee: SeededUser;
  let other: SeededUser;

  const http = () => request(app.getHttpServer());
  const as = (user: SeededUser) => bearerFor(jwt, user);
  const dataOf = <T>(res: { body: unknown }) => (res.body as Body<T>).data;
  const errorOf = (res: { body: unknown }) => (res.body as Body).error;

  const template = (body: Record<string, unknown> = {}) => ({
    nameAr: `نموذج ${tag}`,
    category: 'NDA',
    language: 'AR',
    body: '<p>بين {{office.name}} و{{client.fullName}}</p>',
    ...body,
  });

  async function seedOffice(name: string): Promise<string> {
    const office = await raw.office.create({
      data: { name, settings: { create: {} }, subscriptions: liveSubscription() },
    });
    officeIds.push(office.id);
    return office.id;
  }

  async function seedUser(officeId: string, role: Role): Promise<SeededUser> {
    const user = await raw.user.create({
      data: {
        officeId,
        fullName: `${role} ${tag}`,
        email: `templates-${randomUUID()}@example.test`,
        passwordHash: '!',
        role,
      },
    });
    return { userId: user.id, officeId, role };
  }

  const addPlatform = async (body: Record<string, unknown> = {}) =>
    dataOf<Template>(
      await http().post('/api/v1/admin/templates').set(admin).send(template(body)).expect(201),
    );

  const addOwn = async (user: SeededUser, body: Record<string, unknown> = {}) =>
    dataOf<Template>(
      await http().post('/api/v1/templates').set(as(user)).send(template(body)).expect(201),
    );

  const listIds = async (user: SeededUser, query = '') =>
    dataOf<Template[]>(
      await http()
        .get(`/api/v1/templates?limit=100&search=${tag}${query}`)
        .set(as(user))
        .expect(200),
    ).map((row) => row.id);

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
    // unscoped: fixtures across offices, platform rows and the platform admin.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);

    email = `admin-${randomUUID()}@example.test`;
    adminId = (
      await raw.platformAdmin.create({
        data: {
          email,
          fullName: 'Platform Admin',
          passwordHash: await new PasswordHasher().hash(PASSWORD),
        },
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

    const officeId = await seedOffice(`Templates office ${tag}`);
    manager = await seedUser(officeId, 'OFFICE_MANAGER');
    senior = await seedUser(officeId, 'SENIOR_LAWYER');
    lawyer = await seedUser(officeId, 'LAWYER');
    trainee = await seedUser(officeId, 'TRAINEE');
    other = await seedUser(await seedOffice(`Other templates office ${tag}`), 'OFFICE_MANAGER');
  }, 60_000);

  afterAll(async () => {
    if (raw) {
      const where = { officeId: { in: officeIds } };
      await raw.documentTemplate.deleteMany({ where });
      await raw.documentTemplate.deleteMany({
        where: { officeId: null, nameAr: { contains: tag } },
      });
      await raw.auditLog.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.officeSettings.deleteMany({ where });
      await raw.user.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
      await raw.platformAuditLog.deleteMany({ where: { adminId } });
      await raw.platformSession.deleteMany({ where: { adminId } });
      await raw.platformRecoveryCode.deleteMany({ where: { adminId } });
      await raw.platformAdmin.deleteMany({ where: { id: adminId } });
      await raw.loginAttempt.deleteMany({ where: { email } });
    }
    await app?.close();
    process.env = savedEnv;
  });

  it('should let the admin manage platform templates, audited, and show them to every office', async () => {
    const created = await addPlatform({ body: '<p onclick="x()">{{today}}</p><script>x</script>' });
    expect(created).toMatchObject({ isPlatform: true, body: '<p>{{today}}</p>' });
    const edited = await http()
      .patch(`/api/v1/admin/templates/${created.id}`)
      .set(admin)
      .send({ nameEn: 'NDA', country: 'PALESTINE' })
      .expect(200);
    expect(dataOf<Template>(edited)).toMatchObject({ nameEn: 'NDA', country: 'PALESTINE' });
    expect(await listIds(trainee)).toContain(created.id);
    expect(await listIds(other)).toContain(created.id);
    const admins = await raw.platformAuditLog.findMany({
      where: { adminId, entityId: created.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(admins.map((row) => row.action)).toEqual(['TEMPLATE_CREATED', 'TEMPLATE_UPDATED']);

    await http().delete(`/api/v1/admin/templates/${created.id}`).set(admin).expect(204);
    expect(await listIds(trainee)).not.toContain(created.id);
  });

  it('should refuse office tokens on the admin routes and office templates through the admin', async () => {
    const office = await http().get('/api/v1/admin/templates').set(as(manager));
    expect([401, 403]).toContain(office.status);
    const own = await addOwn(manager);
    await http().get(`/api/v1/admin/templates/${own.id}`).set(admin).expect(404);
    await http()
      .patch(`/api/v1/admin/templates/${own.id}`)
      .set(admin)
      .send({ nameAr: 'x' })
      .expect(404);
  });

  it('should let OM and SL manage their own templates, audited, and keep platform rows read-only', async () => {
    const own = await addOwn(senior, { body: '<p>{{ parties[DEFENDANT].name }}</p>' });
    expect(own.isPlatform).toBe(false);
    const updated = await http()
      .patch(`/api/v1/templates/${own.id}`)
      .set(as(manager))
      .send({ category: 'POA', body: '<h2>{{file.fileNumber}}</h2>' })
      .expect(200);
    expect(dataOf<Template>(updated).body).toBe('<h2>{{file.fileNumber}}</h2>');

    const platform = await addPlatform();
    expect(
      errorOf(
        await http()
          .patch(`/api/v1/templates/${platform.id}`)
          .set(as(manager))
          .send({ nameAr: 'x' })
          .expect(403),
      )?.code,
    ).toBe('AUTH-100');
    await http().delete(`/api/v1/templates/${platform.id}`).set(as(manager)).expect(403);

    await http().delete(`/api/v1/templates/${own.id}`).set(as(manager)).expect(204);
    const audit = await raw.auditLog.findMany({
      where: { officeId: manager.officeId, entityType: 'DocumentTemplate', entityId: own.id },
      orderBy: { occurredAt: 'asc' },
    });
    expect(audit.map((row) => row.action)).toEqual(['CREATE', 'UPDATE', 'DELETE']);
    expect(audit[1]?.newValues).toMatchObject({
      category: 'POA',
      bodyLength: '<h2>{{file.fileNumber}}</h2>'.length,
    });
  });

  it('should duplicate a platform template into the office', async () => {
    const platform = await addPlatform({ category: 'RENTAL' });
    const copy = dataOf<Template>(
      await http()
        .post(`/api/v1/templates/${platform.id}/duplicate`)
        .set(as(senior))
        .send({ nameAr: `نسختي ${tag}` })
        .expect(201),
    );
    expect(copy).toMatchObject({ isPlatform: false, nameAr: `نسختي ${tag}`, body: platform.body });
    expect(await listIds(lawyer, '&source=OFFICE')).toContain(copy.id);
    expect(await listIds(lawyer, '&source=OFFICE')).not.toContain(platform.id);
    expect(await listIds(other)).not.toContain(copy.id);
  });

  it('should filter by category, language and country (any-country templates included)', async () => {
    const palestine = await addPlatform({ category: 'WILL', language: 'EN', country: 'PALESTINE' });
    const jordan = await addPlatform({ category: 'WILL', language: 'EN', country: 'JORDAN' });
    const anywhere = await addPlatform({ category: 'WILL', language: 'EN' });
    const arabic = await addPlatform({ category: 'WILL' });
    const ids = await listIds(lawyer, '&category=WILL&language=EN&country=PALESTINE');
    expect(ids).toEqual(expect.arrayContaining([palestine.id, anywhere.id]));
    expect(ids).not.toContain(jordan.id);
    expect(ids).not.toContain(arabic.id);
  });

  it('should reject unknown merge fields naming them, and refuse roles without the permission', async () => {
    const res = await http()
      .post('/api/v1/templates')
      .set(as(manager))
      .send(template({ body: '<p>{{client.salary}}</p>' }))
      .expect(400);
    expect(errorOf(res)).toMatchObject({
      code: 'VAL-001',
      details: [
        {
          field: 'body',
          message: 'validation.unknownMergeField',
          params: { field: 'client.salary' },
        },
      ],
    });
    // Braces the contract saw apart are joined by the sanitizer, then caught.
    const joined = await http()
      .post('/api/v1/templates')
      .set(as(manager))
      .send(template({ body: '{<a></a>{client.salary}<a></a>}' }))
      .expect(400);
    expect(errorOf(joined)?.details?.[0]?.params).toEqual({ field: 'client.salary' });

    await http().post('/api/v1/templates').set(as(lawyer)).send(template()).expect(403);
    await http().post('/api/v1/templates').set(as(trainee)).send(template()).expect(403);
    const own = await addOwn(manager);
    for (const user of [lawyer, trainee]) {
      await http()
        .patch(`/api/v1/templates/${own.id}`)
        .set(as(user))
        .send({ nameAr: 'x' })
        .expect(403);
      await http().delete(`/api/v1/templates/${own.id}`).set(as(user)).expect(403);
    }
    await http().get('/api/v1/templates').expect(401);
    const platform = await addPlatform();
    await http()
      .post(`/api/v1/templates/${platform.id}/duplicate`)
      .set(as(lawyer))
      .send({})
      .expect(403);
    await http().get(`/api/v1/templates/${platform.id}`).set(as(trainee)).expect(200);
  });

  it("should answer 404 for another office's template on every route", async () => {
    const theirs = await addOwn(other);
    const path = `/api/v1/templates/${theirs.id}`;
    await http().get(path).set(as(manager)).expect(404);
    await http().patch(path).set(as(manager)).send({ nameAr: 'x' }).expect(404);
    await http().delete(path).set(as(manager)).expect(404);
    await http().post(`${path}/duplicate`).set(as(manager)).send({}).expect(404);
    expect(await listIds(manager)).not.toContain(theirs.id);
    expect(
      (await raw.documentTemplate.findUniqueOrThrow({ where: { id: theirs.id } })).nameAr,
    ).toBe(theirs.nameAr);
    await http().get('/api/v1/templates/not-a-uuid').set(as(manager)).expect(404);
  });
});
