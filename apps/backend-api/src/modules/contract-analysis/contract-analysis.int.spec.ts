import { randomUUID } from 'node:crypto';

import { ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';

import { ContractAnalyzer } from './contract-analyzer';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { getQueue, QUEUE } from '../../common/queue/queues';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { AppConfig } from '../../config/app-config';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { PrismaClient } from '../../generated/prisma/client';
import { AiAccess } from '../ai/ai-access';
import { AiCostAlert } from '../ai/ai-cost-alert';
import { AiExecutor } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import { AiJobs } from '../ai/ai-jobs';
import { AiProviders } from '../ai/ai-providers';
import { AiProcessor } from '../ai/workers/ai.processor';
import { bearerFor } from '../auth/auth.test-helper';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

type Person = { userId: string; officeId: string; role: string };

const TEXT =
  'Lease between Layla Haddad and the tenant. The tenant pays a penalty of 50% of the yearly rent for any late payment. ';
const ANALYSIS = {
  riskScore: 70,
  riskLevel: 'HIGH',
  clauses: [
    {
      title: 'Late payment penalty',
      excerpt: 'pays a penalty of 50% of the yearly rent',
      risk: 'HIGH',
      explanation: 'Disproportionate under the civil code.',
    },
    {
      title: 'Invented clause',
      excerpt: 'the landlord may evict without notice',
      risk: 'MEDIUM',
      explanation: 'Not in the contract.',
    },
  ],
  missingClauses: ['Dispute resolution'],
  recommendations: ['Cap the penalty at a reasonable rate.'],
};

/** D-282 end to end on real PostgreSQL and Redis, with the fake provider (never a real one in CI). */
describe('Contract analysis (integration)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  let processor: AiProcessor;
  let providers: AiProviders;
  let manager: Person;
  let lawyer: Person;
  let otherLawyer: Person;
  let stranger: Person;
  let admin: Person;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };

  async function seedOffice(name: string, subscriptions: object = liveSubscription()) {
    const office = await raw.office.create({
      data: { name, settings: { create: {} }, subscriptions },
    });
    officeIds.push(office.id);
    const person = async (role: string): Promise<Person> => {
      const user = await raw.user.create({
        data: {
          officeId: office.id,
          fullName: role === 'LAWYER' ? 'Layla Haddad' : `Person ${randomUUID().slice(0, 6)}`,
          email: `ca-${randomUUID()}@example.test`,
          passwordHash: '!',
          role: role as never,
        },
      });
      return { userId: user.id, officeId: office.id, role };
    };
    return person;
  }

  async function contractOf(owner: Person, isConfidential = false) {
    const file = await raw.legalFile.create({
      data: {
        officeId: owner.officeId,
        fileNumber: `CA-${randomUUID()}`,
        title: 'Lease review',
        fileType: 'LITIGATION',
        responsibleLawyerId: owner.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    const stored = {
      originalFilename: 'lease.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024n,
      checksumSha256: 'a'.repeat(64),
      storageKey: `${owner.officeId}/${file.id}/${randomUUID()}.pdf`,
    };
    const document = await raw.document.create({
      data: {
        officeId: owner.officeId,
        fileId: file.id,
        name: 'Lease',
        status: 'READY',
        isConfidential,
        ...stored,
        uploadedById: owner.userId,
      },
    });
    await raw.documentVersion.create({
      data: {
        officeId: owner.officeId,
        documentId: document.id,
        versionNumber: 1,
        createdById: owner.userId,
        ...stored,
      },
    });
    await raw.documentText.create({
      data: {
        officeId: owner.officeId,
        documentId: document.id,
        versionNumber: 1,
        text: TEXT.repeat(5),
      },
    });
    return document;
  }

  const post = (person: Person, documentId: string, body: object = { language: 'EN' }) =>
    request(app.getHttpServer())
      .post(`/api/v1/documents/${documentId}/contract-analysis`)
      .set(bearerFor(jwt, person))
      .send(body);
  const get = (person: Person, documentId: string) =>
    request(app.getHttpServer())
      .get(`/api/v1/documents/${documentId}/contract-analysis`)
      .set(bearerFor(jwt, person));

  /** Runs the queued job the way the worker does. */
  async function runQueued(person: Person, jobId: string): Promise<void> {
    const job = (await (getQueue(app, QUEUE.AI) as Queue).getJob(
      `${person.officeId}_${jobId}`,
    )) as Job;
    try {
      await processor.process(job);
    } catch (error) {
      job.attemptsMade = job.opts.attempts ?? 1;
      await processor.onFailed(job, error as Error);
    }
  }

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      NODE_ENV: 'test',
      AI_PRIMARY_PROVIDER: 'fake',
      AI_FALLBACK_PROVIDER: 'none',
      BULLMQ_PREFIX: `test-ca-${randomUUID().slice(0, 8)}`,
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: fixtures for two offices and checks across them.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);
    providers = app.get(AiProviders, { strict: false });
    const registry = app.get(AiJobRegistry, { strict: false });
    // The worker provides the analyzer; this app is the API, so the test builds it the same way.
    new ContractAnalyzer(
      app.get(AiExecutor, { strict: false }),
      app.get(AiAccess, { strict: false }),
      app.get(PrismaService),
      app.get(UnitOfWork),
      registry,
      app.get(ClsService),
    ).onModuleInit();
    processor = new AiProcessor(
      app.get(TenantRunner),
      app.get(PrismaService),
      await app.resolve(PinoLogger),
      registry,
      app.get(AiJobs, { strict: false }),
      app.get(AiCostAlert, { strict: false }),
      app.get(AppConfig),
      app.get(ModuleRef),
    );
    const person = await seedOffice('Contract office A');
    manager = await person('OFFICE_MANAGER');
    lawyer = await person('LAWYER');
    otherLawyer = await person('SENIOR_LAWYER');
    // The office's administrator: no `use:ai` in the matrix.
    admin = await person('ADMIN');
    stranger = await (await seedOffice('Contract office B'))('OFFICE_MANAGER');
    providers.fake.define('CONTRACT_ANALYSIS', () => ANALYSIS);
  }, 120_000);

  afterEach(() => providers.fake.reset());

  afterAll(async () => {
    if (!raw) return;
    for (const table of [
      'contractAnalysis',
      'aiUsage',
      'aiJob',
      'auditLog',
      'documentText',
      'documentVersion',
      'document',
    ] as const) {
      await (raw[table] as unknown as { deleteMany(a: object): Promise<unknown> }).deleteMany({
        where: { officeId: { in: officeIds } },
      });
    }
    await app.close();
    process.env = savedEnv;
  });

  it('should queue an analysis, store it against the jurisdiction with invented excerpts dropped, then answer 200', async () => {
    const document = await contractOf(lawyer);
    const queued = await post(lawyer, document.id);
    expect(queued.status).toBe(202);
    await expect(
      raw.auditLog.count({
        where: { entityType: 'ContractAnalysis', entityId: queued.body.data.jobId },
      }),
    ).resolves.toBe(1);
    await runQueued(lawyer, queued.body.data.jobId);
    const [sent] = providers.fake.requests;
    expect(sent?.system).toContain('Palestine');
    // The lawyer's own name never reaches the provider (D-131).
    expect(sent?.user).not.toContain('Layla Haddad');
    const stored = await raw.contractAnalysis.findFirstOrThrow({
      where: { documentId: document.id },
    });
    expect(stored).toMatchObject({
      jurisdiction: 'PALESTINE',
      language: 'EN',
      riskScore: 70,
      riskLevel: 'HIGH',
      clauses: [ANALYSIS.clauses[0]],
      droppedClauses: 1,
      promptVersion: 'contract-analysis.v1',
      createdById: lawyer.userId,
    });
    await expect(
      raw.aiUsage.count({ where: { officeId: lawyer.officeId, feature: 'CONTRACT_ANALYSIS' } }),
    ).resolves.toBe(1);
    await expect(
      raw.aiJob.findUniqueOrThrow({ where: { id: queued.body.data.jobId } }),
    ).resolves.toMatchObject({ status: 'SUCCEEDED', result: { analysisId: stored.id } });

    const again = await post(lawyer, document.id);
    expect([again.status, again.body.data.id]).toEqual([200, stored.id]);
    const listed = await get(manager, document.id);
    expect(listed.body.data).toEqual([
      expect.objectContaining({ id: stored.id, missingClauses: ['Dispute resolution'] }),
    ]);
  });

  it('should join a queued request, and store a forced re-analysis as a newer row read first', async () => {
    const document = await contractOf(lawyer);
    const first = await post(lawyer, document.id);
    const joined = await post(lawyer, document.id);
    expect(joined.body.data.jobId).toBe(first.body.data.jobId);
    await expect(
      raw.auditLog.count({
        where: { entityType: 'ContractAnalysis', entityId: first.body.data.jobId },
      }),
    ).resolves.toBe(1);
    await runQueued(lawyer, first.body.data.jobId);
    const forced = await post(lawyer, document.id, { language: 'EN', force: true });
    expect(forced.status).toBe(202);
    expect(forced.body.data.jobId).not.toBe(first.body.data.jobId);
    await runQueued(lawyer, forced.body.data.jobId);
    const rows = await raw.contractAnalysis.findMany({
      where: { documentId: document.id },
      orderBy: { regeneration: 'asc' },
      select: { id: true, regeneration: true },
    });
    expect(rows.map((row) => row.regeneration)).toEqual([0, 1]);
    const listed = await get(lawyer, document.id);
    expect(listed.body.data.map((row: { id: string }) => row.id)).toEqual([rows[1]?.id]);
  });

  it('should refuse a role without use:ai (403) and validate the request', async () => {
    const document = await contractOf(lawyer);
    for (const response of [await post(admin, document.id), await get(admin, document.id)]) {
      expect(response.status).toBe(403);
    }
    const invalid = await post(lawyer, document.id, { language: 'FR' });
    expect([invalid.status, invalid.body.error.code]).toEqual([400, 'VAL-001']);
    const notAnId = await get(lawyer, 'not-a-uuid');
    expect([notAnId.status, notAnId.body.error.code]).toEqual([404, 'RES-001']);
  });

  it('should fail the job with AI-004 when the answer stays invalid after one repair', async () => {
    const document = await contractOf(lawyer);
    providers.fake.script({ text: 'not json' }, { json: { riskScore: 500 } });
    const queued = await post(lawyer, document.id, { language: 'AR' });
    await runQueued(lawyer, queued.body.data.jobId);
    await expect(
      raw.aiJob.findUniqueOrThrow({ where: { id: queued.body.data.jobId } }),
    ).resolves.toMatchObject({ status: 'FAILED', errorCode: 'AI-004' });
    expect((await get(lawyer, document.id)).body.data).toEqual([]);
  });

  it('should hide the document from another office and from people who cannot see it (404)', async () => {
    const document = await contractOf(lawyer, true);
    for (const response of [
      await post(stranger, document.id),
      await get(stranger, document.id),
      await post(otherLawyer, document.id),
      await get(otherLawyer, document.id),
    ]) {
      expect([response.status, response.body.error.code]).toEqual([404, 'RES-001']);
    }
  });

  it('should refuse with AI-005 when the office switched AI off, and AUTH-103 over the quota', async () => {
    const document = await contractOf(lawyer);
    await raw.officeSettings.update({
      where: { officeId: lawyer.officeId },
      data: { enableAi: false },
    });
    try {
      expect((await post(lawyer, document.id)).body.error.code).toBe('AI-005');
    } finally {
      await raw.officeSettings.update({
        where: { officeId: lawyer.officeId },
        data: { enableAi: true },
      });
    }
    // A plan without the contract analysis flag (D-297): 403 AUTH-102 before anything is queued.
    const withoutFlag = await seedOffice('Contract office no flag', {
      create: {
        status: 'ACTIVE',
        currentPeriodStart: new Date(),
        plan: {
          connectOrCreate: {
            where: { code: 'INT_CONTRACT_NO_FLAG' },
            create: {
              code: 'INT_CONTRACT_NO_FLAG',
              name: 'No contract analysis',
              market: 'GLOBAL',
              priceMonthly: '0',
              currency: 'USD',
              aiQuotaMonthly: null,
              contractAnalysesMonthly: null,
              storageQuotaMb: 100,
              features: {},
              sortOrder: 998,
            },
          },
        },
      },
    });
    const unflagged = await withoutFlag('LAWYER');
    const notIncluded = await post(unflagged, (await contractOf(unflagged)).id);
    expect([notIncluded.status, notIncluded.body.error.code]).toEqual([403, 'AUTH-102']);
    // Contract analyses count against their own monthly quota, not the shared one (D-297).
    const person = await seedOffice('Contract office quota', {
      create: {
        status: 'ACTIVE',
        currentPeriodStart: new Date(),
        plan: {
          connectOrCreate: {
            where: { code: 'INT_CONTRACT_ANALYSES_QUOTA' },
            create: {
              code: 'INT_CONTRACT_ANALYSES_QUOTA',
              name: 'Quota test',
              market: 'GLOBAL',
              priceMonthly: '0',
              currency: 'USD',
              aiQuotaMonthly: null,
              contractAnalysesMonthly: 1,
              ocrPagesMonthly: 10,
              storageQuotaMb: 100,
              features: { contractAnalysis: true },
              sortOrder: 999,
            },
          },
        },
      },
    });
    const limited = await person('LAWYER');
    const contract = await contractOf(limited);
    await raw.aiUsage.create({
      data: {
        officeId: limited.officeId,
        feature: 'CONTRACT_ANALYSIS',
        provider: 'fake',
        model: 'fake-1',
        inputTokens: 1,
        outputTokens: 1,
        costUsd: '0',
        durationMs: 1,
      },
    });
    const refused = await post(limited, contract.id);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'AUTH-103']);
    expect(refused.body.error.details[0].params).toMatchObject({
      remaining: '0',
      quota: '1',
      feature: 'CONTRACT_ANALYSIS',
    });
    expect(providers.fake.requests).toHaveLength(0);
  });
});
