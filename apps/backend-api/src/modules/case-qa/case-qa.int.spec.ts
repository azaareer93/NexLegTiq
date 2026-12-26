import { randomUUID } from 'node:crypto';

import { ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { OfficeId } from '@nexlegtiq/shared-types';
import type { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';

import { CaseAnswerer, TOP_K } from './case-answerer';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { getQueue, QUEUE } from '../../common/queue/queues';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { AppConfig } from '../../config/app-config';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { PrismaClient } from '../../generated/prisma/client';
import { AiCache } from '../ai/ai-cache';
import { AiCostAlert } from '../ai/ai-cost-alert';
import { AiExecutor } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import { AiJobs } from '../ai/ai-jobs';
import { AiProviders } from '../ai/ai-providers';
import type { AiRequest } from '../ai/providers/ai-provider';
import { fakeVector } from '../ai/providers/fake.provider';
import { AiProcessor } from '../ai/workers/ai.processor';
import { bearerFor } from '../auth/auth.test-helper';
import { EmbeddingIndexer } from '../embeddings/embedding-indexer';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

interface Person {
  userId: string;
  officeId: string;
  role: string;
}
type NewDocument = { name?: string; isConfidential?: boolean; index?: boolean };

const RENT = 'Layla Haddad paid the March rent of 3,000 shekels on time.';
const QUESTION = 'Did Layla Haddad pay the rent of March?';

/** D-290 end to end on real PostgreSQL and Redis, with the fake providers (never a real one in CI). */
describe('Case questions (integration)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  let processor: AiProcessor;
  let providers: AiProviders;
  let indexer: EmbeddingIndexer;
  let manager: Person;
  let lawyer: Person;
  let trainee: Person;
  let senior: Person;
  let colleague: Person;
  let admin: Person;
  let stranger: Person;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };

  async function seedOffice(name: string) {
    const { id: officeId } = await raw.office.create({
      data: { name, settings: { create: {} }, subscriptions: liveSubscription() },
    });
    officeIds.push(officeId);
    return async (role: string): Promise<Person> => {
      const user = await raw.user.create({
        data: {
          officeId,
          fullName: 'Colleague',
          email: `qa-${randomUUID()}@example.test`,
          passwordHash: '!',
          role: role as never,
        },
      });
      return { userId: user.id, officeId, role };
    };
  }

  /** A file of `owner`, whose only witness is Layla Haddad. */
  async function newFile(owner = lawyer): Promise<string> {
    const { officeId, userId } = owner;
    const { id: fileId } = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `QA-${randomUUID()}`,
        title: 'Rent claim',
        fileType: 'LITIGATION',
        responsibleLawyerId: userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    await raw.witness.create({ data: { officeId, fileId, fullName: 'Layla Haddad' } });
    return fileId;
  }

  const embed = (officeId: string, documentId: string) =>
    app
      .get(TenantRunner)
      .run({ officeId: officeId as OfficeId }, () =>
        indexer.run({ documentId }, new AbortController().signal),
      );

  async function newDocument(
    fileId: string,
    text: string,
    { name = 'Letter', isConfidential = false, index = true }: NewDocument = {},
    { officeId, userId } = lawyer,
  ): Promise<string> {
    const stored = {
      originalFilename: 'letter.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024n,
      checksumSha256: 'a'.repeat(64),
      storageKey: `${officeId}/${fileId}/${randomUUID()}.pdf`,
    };
    const { id: documentId } = await raw.document.create({
      data: {
        ...{ officeId, fileId, name, isConfidential, status: 'READY', uploadedById: userId },
        ...stored,
      },
    });
    await raw.documentVersion.create({
      data: { officeId, documentId, versionNumber: 1, createdById: userId, ...stored },
    });
    await raw.documentText.create({ data: { officeId, documentId, versionNumber: 1, text } });
    if (index) await embed(officeId, documentId);
    return documentId;
  }

  const http = (method: 'get' | 'post', person: Person, path: string) =>
    request(app.getHttpServer())[method](`/api/v1/cases/${path}`).set(bearerFor(jwt, person));
  const post = (person: Person, fileId: string, question = QUESTION) =>
    http('post', person, `${fileId}/questions`).send({ question, language: 'EN' });

  /** Asks, then runs the queued job the way the worker does. */
  async function ask(person: Person, fileId: string, question = QUESTION): Promise<string> {
    const { body } = await post(person, fileId, question).expect(202);
    await work(person, body.data.jobId);
    return body.data.jobId;
  }
  async function work(person: Person, jobId: string) {
    const job = (await (getQueue(app, QUEUE.AI) as Queue).getJob(
      `${person.officeId}_${jobId}`,
    )) as Job;
    await processor.process(job);
    return job;
  }
  const answerOf = async (person: Person, fileId: string, jobId: string) =>
    (await http('get', person, `${fileId}/questions/${jobId}`).expect(200)).body.data;

  /** The passages the fake model was given. */
  const passages = (req: AiRequest | undefined) =>
    (
      JSON.parse(req?.user.slice(req.user.indexOf('{'), req.user.lastIndexOf('}') + 1) ?? '{}') as {
        passages: { ref: string; document: string; text: string }[];
      }
    ).passages;

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      NODE_ENV: 'test',
      AI_PRIMARY_PROVIDER: 'fake',
      AI_FALLBACK_PROVIDER: 'none',
      AI_EMBEDDING_PROVIDER: 'fake',
      BULLMQ_PREFIX: `test-qa-${randomUUID().slice(0, 8)}`,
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
    const executor = app.get(AiExecutor, { strict: false });
    const [prisma, cls] = [app.get(PrismaService), app.get(ClsService)];
    // The worker provides these; this app is the API, so the test builds them the same way.
    new CaseAnswerer(
      executor,
      registry,
      app.get(AiCache, { strict: false }),
      prisma,
      app.get(FieldCipher),
      cls,
    ).onModuleInit();
    indexer = new EmbeddingIndexer(executor, prisma, app.get(UnitOfWork), new AiJobRegistry(), cls);
    processor = new AiProcessor(
      app.get(TenantRunner),
      prisma,
      await app.resolve(PinoLogger),
      registry,
      app.get(AiJobs, { strict: false }),
      app.get(AiCostAlert, { strict: false }),
      app.get(AppConfig),
      app.get(ModuleRef),
    );
    const inA = await seedOffice('Questions office A');
    manager = await inA('OFFICE_MANAGER');
    lawyer = await inA('LAWYER');
    trainee = await inA('TRAINEE');
    senior = await inA('SENIOR_LAWYER');
    colleague = await inA('LAWYER');
    admin = await inA('ADMIN');
    stranger = await (await seedOffice('Questions office B'))('OFFICE_MANAGER');
    // Quotes the start of every passage it is given.
    providers.fake.define('CASE_QA', (req: AiRequest) => {
      const given = passages(req);
      return {
        found: true,
        answer: given.map((p) => `Yes [${p.ref}].`).join(' '),
        citations: given.map((p) => ({ passage: p.ref, quote: p.text.slice(0, 40) })),
      };
    });
  }, 120_000);

  afterEach(() => providers.fake.reset());

  afterAll(async () => {
    if (!raw) return;
    for (const table of [
      'documentChunk',
      'aiUsage',
      'aiJob',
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
  }, 60_000);

  it('should answer with a checked quote of the document, hiding names from both providers', async () => {
    const fileId = await newFile();
    const text = `Dear sir,\n${RENT}`;
    const documentId = await newDocument(fileId, text);
    const { body } = await post(lawyer, fileId).expect(202);
    const { jobId } = body.data;
    const job = await work(lawyer, jobId);
    // Neither the queue nor the database holds the question in clear.
    expect(JSON.stringify(job.data)).not.toContain('Haddad');
    const row = await raw.aiJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(row).toMatchObject({ status: 'SUCCEEDED', result: { citations: 1, dropped: 0 } });
    const audit = await raw.auditLog.findMany({ where: { entityId: jobId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entityType: 'CaseQuestion', action: 'CREATE' });
    expect(JSON.stringify(audit)).not.toContain('Haddad');

    const sent = providers.fake.requests.map((r) => r.system + r.user).join();
    expect(sent).toContain('[PARTY_1]');
    expect(sent).not.toMatch(/Layla|Haddad/);
    expect(providers.fakeEmbeddings.embedded.at(-1)).toBe('Did [PARTY_1] pay the rent of March?');

    expect(await answerOf(lawyer, fileId, jobId)).toMatchObject({
      status: 'VERIFIED',
      answer: 'Yes [1].',
      documentsSearched: 1,
      language: 'EN',
      citations: [
        {
          number: 1,
          document: { id: documentId, name: 'Letter', versionNumber: 1 },
          chunkIndex: 0,
          quote: expect.stringMatching(/^Dear sir,\nLayla Haddad paid the/),
          start: 0,
        },
      ],
    });
    const usage = await raw.aiUsage.findMany({
      where: { officeId: lawyer.officeId, feature: 'CASE_QA' },
    });
    expect(usage).toMatchObject([{ partial: false, succeeded: true, userId: lawyer.userId }]);
  });

  it('should drop an invented quote, and say so when the documents hold no answer', async () => {
    const fileId = await newFile();
    await newDocument(fileId, RENT);
    providers.fake.script({
      json: {
        found: true,
        answer: 'Paid [P1]. Forgiven [P2].',
        citations: [
          { passage: 'P1', quote: 'paid the March rent of 3,000 shekels' },
          { passage: 'P1', quote: 'The landlord forgave the whole debt' },
        ],
      },
    });
    const partly = await answerOf(lawyer, fileId, await ask(lawyer, fileId));
    expect(partly).toMatchObject({ status: 'PARTIALLY_VERIFIED', answer: 'Paid [1]. Forgiven.' });
    expect(partly.citations).toHaveLength(1);
    providers.fake.script({ json: { found: false, answer: '', citations: [] } });
    expect(await answerOf(lawyer, fileId, await ask(lawyer, fileId))).toMatchObject({
      status: 'NOT_FOUND',
      answer: null,
      citations: [],
    });
  });

  it('should read the nearest chunks of this file only, at most TOP_K, current ones', async () => {
    const fileId = await newFile();
    const paragraph = (n: number) => `Paragraph ${n} about nothing. `.repeat(60);
    const long = Array.from({ length: 24 }, (_, i) => paragraph(i)).join('\n\n');
    const documentId = await newDocument(fileId, long, { name: 'Long' });
    // Same office, another file; same words, so it would rank as high.
    await newDocument(await newFile(), RENT, { name: 'Other file' });
    // Another office's file with the very question's vector.
    const foreignFile = await newFile(stranger);
    const foreign = await newDocument(foreignFile, RENT, { name: 'Other office' }, stranger);
    const deleted = await newDocument(fileId, RENT, { name: 'Deleted' });
    const replaced = await newDocument(fileId, RENT, { name: 'Replaced' });
    const reread = await newDocument(fileId, RENT, { name: 'Read again' });
    const near = `[${fakeVector('Did [PARTY_1] pay the rent of March?').join(',')}]`;
    await raw.$executeRaw`
      UPDATE document_chunks SET embedding = ${near}::vector
      WHERE document_id = ANY(${[foreign, deleted, replaced, reread]}::uuid[])
         OR (document_id = ${documentId}::uuid AND chunk_index = 7)`;
    const { body } = await post(lawyer, fileId).expect(202);
    // Between the question and its job: deleted, replaced by a new version, extracted again.
    await raw.document.update({ where: { id: deleted }, data: { deletedAt: new Date() } });
    await raw.document.update({ where: { id: replaced }, data: { currentVersion: 2 } });
    await raw.documentText.updateMany({
      where: { documentId: reread },
      data: { updatedAt: new Date(Date.now() + 60_000) },
    });
    await work(lawyer, body.data.jobId);
    const given = passages(providers.fake.requests.at(-1));
    expect(given).toHaveLength(TOP_K);
    expect(new Set(given.map((p) => p.document))).toEqual(new Set(['Long']));
    const { citations } = await answerOf(lawyer, fileId, body.data.jobId);
    // The chunk with the question's own vector comes first, and its offsets point into the whole text.
    expect(citations[0].chunkIndex).toBe(7);
    for (const { quote, start, end } of citations) expect(long.slice(start, end)).toBe(quote);
  });

  it('should search a confidential document only for who may see it (D-126)', async () => {
    const fileId = await newFile();
    await newDocument(fileId, RENT, { name: 'Open' });
    await newDocument(fileId, 'A private memo about the March rent.', {
      name: 'Private',
      isConfidential: true,
    });
    const names = async (person: Person) => {
      await ask(person, fileId);
      return passages(providers.fake.requests.at(-1))
        .map((p) => p.document)
        .sort();
    };
    expect(await names(senior)).toEqual(['Open']);
    expect(await names(lawyer)).toEqual(['Open', 'Private']);
    expect(await names(manager)).toEqual(['Open', 'Private']);
  });

  it('should withhold an answer from a colleague, and from its asker once a document is out of reach', async () => {
    const fileId = await newFile();
    const documentId = await newDocument(fileId, RENT);
    const jobId = await ask(senior, fileId);
    await answerOf(senior, fileId, jobId);
    await http('get', manager, `${fileId}/questions/${jobId}`).expect(404);
    await http('get', senior, `${await newFile()}/questions/${jobId}`).expect(404);
    await raw.document.update({ where: { id: documentId }, data: { isConfidential: true } });
    await http('get', senior, `${fileId}/questions/${jobId}`).expect(404);
  });

  it('should refuse a file with nothing indexed (BIZ-034), and an office with AI off (AI-005)', async () => {
    const fileId = await newFile();
    await newDocument(fileId, RENT, { index: false });
    expect((await post(lawyer, fileId).expect(422)).body.error.code).toBe('BIZ-034');
    const where = { officeId: lawyer.officeId };
    await raw.officeSettings.update({ where, data: { enableAi: false } });
    try {
      expect((await post(lawyer, fileId).expect(403)).body.error.code).toBe('AI-005');
    } finally {
      await raw.officeSettings.update({ where, data: { enableAi: true } });
    }
  });

  it('should answer 404 for another office and a file out of scope, 403 without AI rights, 400 for a bad body', async () => {
    const fileId = await newFile();
    await newDocument(fileId, RENT);
    const jobId = await ask(lawyer, fileId);
    for (const person of [stranger, colleague, trainee]) {
      for (const call of [
        () => post(person, fileId),
        () => http('get', person, `${fileId}/questions/${jobId}`),
      ]) {
        const { status, body } = await call();
        expect([status, body.error.code]).toEqual([404, 'RES-001']);
      }
    }
    await post(admin, fileId).expect(403);
    await http('get', admin, `${fileId}/questions/${jobId}`).expect(403);
    await post(lawyer, fileId, ' ').expect(400);
    await post(lawyer, fileId, 'x'.repeat(1001)).expect(400);
  });
});
