import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { SimilarCase } from '@nexlegtiq/shared-contracts';
import type { Role } from '@nexlegtiq/shared-types';
import request from 'supertest';

import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import type { PrismaClient } from '../../generated/prisma/client';
import { AiProviders } from '../ai/ai-providers';
import { bearerFor } from '../auth/auth.test-helper';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

interface Person {
  userId: string;
  officeId: string;
  role: Role;
}

const MODEL = 'fake-embedding';
/** p95 budget of the ticket, on an office the size of the performance seed (D-235). */
const BUDGET_MS = 300;
const PERF_FILES = 5_000;

/** A unit vector whose cosine similarity to `at(1)` is `cos`. */
const at = (cos: number): string =>
  `[${[cos, Math.sqrt(1 - cos * cos), ...Array<number>(1534).fill(0)].join(',')}]`;

/** D-289 on real PostgreSQL + pgvector, through HTTP. */
describe('GET /cases/:id/similar (integration)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let providers: AiProviders;
  const officeIds: string[] = [];
  const noAiPlan = `SIM-${randomUUID()}`;
  const savedEnv = { ...process.env };

  async function newOffice(enableAi = true) {
    const { id: officeId } = await raw.office.create({
      data: {
        name: 'Similar cases',
        settings: { create: { enableAi } },
        subscriptions: liveSubscription(),
      },
    });
    officeIds.push(officeId);
    return async (role: Role): Promise<Person> => {
      const user = await raw.user.create({
        data: {
          officeId,
          fullName: role,
          email: `sim-${randomUUID()}@example.test`,
          passwordHash: '!',
          role,
        },
      });
      return { userId: user.id, officeId, role };
    };
  }

  /** A file of `owner` with its profile vector (none for `cos` null). */
  async function newFile(
    owner: Person,
    title: string,
    cos: number | null,
    data: { isConfidential?: boolean; deletedAt?: Date; closingDate?: Date } = {},
    model = MODEL,
  ): Promise<string> {
    const { officeId, userId } = owner;
    const { id: fileId } = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `SIM-${randomUUID()}`,
        title,
        fileType: 'LITIGATION',
        responsibleLawyerId: userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
        openingDate: new Date('2026-01-01'),
        status: data.closingDate ? 'CLOSED' : 'OPEN',
        ...data,
      },
    });
    if (cos !== null) {
      await raw.$executeRaw`
        INSERT INTO file_embeddings (id, office_id, file_id, model, source_hash, embedding, updated_at)
        VALUES (${randomUUID()}::uuid, ${officeId}::uuid, ${fileId}::uuid, ${model}, ${'0'.repeat(64)},
                ${at(cos)}::vector, now())`;
    }
    return fileId;
  }

  const get = (person: Person, path: string) =>
    request(app.getHttpServer())
      .get(`/api/v1/cases/${path}`)
      .set(bearerFor(app.get(JwtService), person));
  const similar = async (person: Person, fileId: string, query = ''): Promise<SimilarCase[]> =>
    (await get(person, `${fileId}/similar${query}`).expect(200)).body.data;
  const titles = (files: SimilarCase[]) => files.map((file) => file.title);

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      AI_PRIMARY_PROVIDER: 'none',
      AI_FALLBACK_PROVIDER: 'none',
      AI_EMBEDDING_PROVIDER: 'fake',
      BULLMQ_PREFIX: `test-sim-${randomUUID().slice(0, 8)}`,
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: fixtures for several offices.
    raw = app.get(PrismaService).unscoped();
    providers = app.get(AiProviders, { strict: false });
  });

  afterAll(async () => {
    const where = { officeId: { in: officeIds } };
    await raw.auditLog.deleteMany({ where });
    await raw.fileTeamMember.deleteMany({ where });
    await raw.legalFile.deleteMany({ where });
    await raw.user.deleteMany({ where });
    await raw.subscription.deleteMany({ where });
    await raw.plan.deleteMany({ where: { code: noAiPlan } });
    await raw.officeSettings.deleteMany({ where });
    await raw.office.deleteMany({ where: { id: { in: officeIds } } });
    await app.close();
    process.env = savedEnv;
  }, 120_000);

  it('should rank the files by similarity without calling a provider, leaving out itself, deleted and other-model files', async () => {
    const lawyer = await (await newOffice())('LAWYER');
    const source = await newFile(lawyer, 'Source', 1);
    await newFile(lawyer, 'Far', 0.2);
    await newFile(lawyer, 'Near', 0.9, { closingDate: new Date('2026-05-01') });
    await newFile(lawyer, 'Middle', 0.5);
    await newFile(lawyer, 'Opposite', -1);
    await newFile(lawyer, 'Deleted', 0.95, { deletedAt: new Date() });
    await newFile(lawyer, 'Old model', 0.95, {}, 'older-model');
    await newFile(lawyer, 'Not embedded', null);

    const found = await similar(lawyer, source);
    expect(titles(found)).toEqual(['Near', 'Middle', 'Far', 'Opposite']);
    expect(found[0]).toMatchObject({
      fileType: 'LITIGATION',
      status: 'CLOSED',
      closingDate: '2026-05-01',
    });
    expect(found[0]?.fileTypeName.nameEn).toBeTruthy();
    expect(found.map((file) => Number(file.score.toFixed(3)))).toEqual([0.9, 0.5, 0.2, 0]);
    expect(titles(await similar(lawyer, source, '?limit=2'))).toEqual(['Near', 'Middle']);
    await get(lawyer, `${source}/similar?limit=51`).expect(400);
    expect(providers.fakeEmbeddings.embedded).toEqual([]);
  });

  it('should apply the case scope and confidentiality before the limit (D-051, D-096)', async () => {
    const inOffice = await newOffice();
    const [manager, senior, lawyer, other] = [
      await inOffice('OFFICE_MANAGER'),
      await inOffice('SENIOR_LAWYER'),
      await inOffice('LAWYER'),
      await inOffice('LAWYER'),
    ];
    const source = await newFile(lawyer, 'Source', 1);
    await newFile(other, 'Hidden secret', 0.99, { isConfidential: true });
    await newFile(other, 'Hidden from lawyer', 0.9);
    const shared = await newFile(other, 'Shared with lawyer', 0.8, { isConfidential: true });
    await raw.fileTeamMember.create({
      data: { officeId: lawyer.officeId, fileId: shared, userId: lawyer.userId, role: 'MEMBER' },
    });
    await newFile(lawyer, 'Own', 0.1);

    expect(titles(await similar(lawyer, source, '?limit=2'))).toEqual([
      'Shared with lawyer',
      'Own',
    ]);
    expect(titles(await similar(senior, source))).toEqual(['Hidden from lawyer', 'Own']);
    expect(titles(await similar(manager, source, '?limit=1'))).toEqual(['Hidden secret']);
    // A file the caller may not see is no starting point either.
    await get(other, `${source}/similar`).expect(404);
  });

  it("should answer 404 for another office's file and never list its files", async () => {
    const a = await (await newOffice())('OFFICE_MANAGER');
    const b = await (await newOffice())('OFFICE_MANAGER');
    const source = await newFile(a, 'Source of A', 1);
    await newFile(a, 'File of A', 0.5);
    await newFile(b, 'File of B', 1);
    // With a limit of 1, B's nearer file would take the only place if the query ranked it.
    expect(titles(await similar(a, source, '?limit=1'))).toEqual(['File of A']);
    const { body } = await get(b, `${source}/similar`).expect(404);
    expect(body.error.code).toBe('RES-001');
    await get(a, 'not-an-id/similar').expect(404);
  });

  it('should be empty while the file has no vector, 403 with AI off, not in the plan or without use:ai', async () => {
    const inOffice = await newOffice();
    const lawyer = await inOffice('LAWYER');
    const source = await newFile(lawyer, 'Not embedded yet', null);
    await newFile(lawyer, 'Embedded', 1);
    expect(await similar(lawyer, source)).toEqual([]);
    const older = await newFile(lawyer, 'Embedded by an older model', 1, {}, 'older-model');
    expect(await similar(lawyer, older)).toEqual([]);

    const admin = await inOffice('ADMIN');
    expect((await get(admin, `${source}/similar`).expect(403)).body.error.code).toBe('AUTH-100');

    const off = await (await newOffice(false))('LAWYER');
    const file = await newFile(off, 'AI off', 1);
    expect((await get(off, `${file}/similar`).expect(403)).body.error.code).toBe('AI-005');

    const noPlan = await (await newOffice())('LAWYER');
    const plan = await raw.plan.create({
      data: {
        code: noAiPlan,
        name: 'Without AI',
        market: 'GLOBAL',
        priceMonthly: '0',
        currency: 'USD',
        storageQuotaMb: 100,
        isActive: false,
        features: { ai: false },
      },
    });
    await raw.subscription.updateMany({
      where: { officeId: noPlan.officeId },
      data: { planId: plan.id },
    });
    const own = await newFile(noPlan, 'Plan without AI', 1);
    expect((await get(noPlan, `${own}/similar`).expect(403)).body.error.code).toBe('AUTH-102');
  });

  it(`should answer within ${BUDGET_MS} ms (p95) with ${PERF_FILES} files in the office`, async () => {
    const inOffice = await newOffice();
    const [manager, senior] = [await inOffice('OFFICE_MANAGER'), await inOffice('SENIOR_LAWYER')];
    const source = await newFile(manager, 'Source', 1);
    await raw.$executeRaw`
      INSERT INTO legal_files (id, office_id, file_number, title, file_type, responsible_lawyer_id,
                               jurisdiction, currency, updated_at)
      SELECT nlq_uuid_v7(), ${manager.officeId}::uuid, 'PERF-' || g, 'Perf ' || g, 'LITIGATION',
             ${manager.userId}::uuid, 'PALESTINE', 'ILS', now()
      FROM generate_series(1, ${PERF_FILES}) g`;
    // Full-size vectors, each its own (`f.id` correlates the subquery), so every distance reads 6 kB as real ones do.
    await raw.$executeRaw`
      INSERT INTO file_embeddings (id, office_id, file_id, model, source_hash, embedding, updated_at)
      SELECT nlq_uuid_v7(), f.office_id, f.id, ${MODEL}, repeat('0', 64),
             (SELECT array_agg(random() - 0.5) FROM generate_series(1, 1536) WHERE f.id IS NOT NULL)::vector, now()
      FROM legal_files f WHERE f.office_id = ${manager.officeId}::uuid AND f.id <> ${source}::uuid`;
    await raw.$executeRaw`ANALYZE legal_files, file_embeddings`;
    for (const person of [manager, senior]) {
      for (let i = 0; i < 3; i += 1) await similar(person, source);
      const samples: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const started = performance.now();
        expect(await similar(person, source)).toHaveLength(10);
        samples.push(performance.now() - started);
      }
      samples.sort((x, y) => x - y);
      const p95 = samples[18] ?? Infinity;
      process.stdout.write(`similar cases p95 (${person.role}): ${Math.round(p95)} ms\n`);
      expect(p95).toBeLessThan(BUDGET_MS);
    }
  }, 300_000);
});
