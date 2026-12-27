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

import { EvidencePassages } from './evidence-passages';
import { EvidenceSuggester } from './evidence-suggester';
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
interface Suggestion {
  id: string;
  claimId: string;
  kind: string;
  document: { id: string } | null;
  excerpt: string | null;
  status: string;
}

const LETTER =
  'To whom it may concern:\nLayla Haddad paid the March rent of 3,000 shekels on time, by bank transfer.';

/** D-281 end to end on real PostgreSQL and Redis, with the fake provider (never a real one in CI). */
describe('Evidence suggestions (integration)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  let processor: AiProcessor;
  let providers: AiProviders;
  let indexer: EmbeddingIndexer;
  let manager: Person;
  let lawyer: Person;
  let senior: Person;
  let trainee: Person;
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
          fullName: role === 'LAWYER' ? 'Layla Haddad' : 'Colleague',
          email: `evi-${randomUUID()}@example.test`,
          passwordHash: '!',
          role: role as never,
        },
      });
      return { userId: user.id, officeId, role };
    };
  }

  /** A file of `lawyer`, with `trainee` on its team. */
  async function newFile(title = 'Rent claim'): Promise<string> {
    const { officeId, userId } = lawyer;
    const { id: fileId } = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `EVI-${randomUUID()}`,
        title,
        fileType: 'LITIGATION',
        responsibleLawyerId: userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    await raw.fileTeamMember.create({
      data: { officeId, fileId, userId: trainee.userId, role: 'MEMBER' },
    });
    return fileId;
  }

  async function newDocument(
    fileId: string,
    text: string | null,
    { name = 'Letter', isConfidential = false } = {},
  ): Promise<string> {
    const { officeId, userId } = lawyer;
    const stored = {
      originalFilename: 'letter.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024n,
      checksumSha256: 'a'.repeat(64),
      storageKey: `${officeId}/${fileId}/${randomUUID()}.pdf`,
    };
    const { id: documentId } = await raw.document.create({
      data: {
        officeId,
        fileId,
        name,
        status: 'READY',
        isConfidential,
        ...stored,
        uploadedById: userId,
      },
    });
    await raw.documentVersion.create({
      data: { officeId, documentId, versionNumber: 1, createdById: userId, ...stored },
    });
    if (text !== null) {
      await raw.documentText.create({ data: { officeId, documentId, versionNumber: 1, text } });
    }
    return documentId;
  }

  const http = (method: 'get' | 'post' | 'patch' | 'delete', person: Person, path: string) =>
    request(app.getHttpServer())[method](`/api/v1/cases/${path}`).set(bearerFor(jwt, person));

  const addClaim = async (fileId: string, text = 'The rent was paid'): Promise<string> =>
    (await http('post', lawyer, `${fileId}/claims`).send({ kind: 'CLAIM', text }).expect(201)).body
      .data.id;

  /** Asks, then runs the queued job the way the worker does. */
  async function suggest(person: Person, fileId: string): Promise<string> {
    const { body } = await http('post', person, `${fileId}/evidence-suggestions`)
      .send({ language: 'EN' })
      .expect(202);
    const job = (await (getQueue(app, QUEUE.AI) as Queue).getJob(
      `${person.officeId}_${body.data.jobId}`,
    )) as Job;
    await processor.process(job);
    return body.data.jobId;
  }

  const list = async (person: Person, fileId: string): Promise<Suggestion[]> =>
    (await http('get', person, `${fileId}/evidence-suggestions`).expect(200)).body.data;

  /** The material the fake provider was given. */
  const material = (req: AiRequest) =>
    JSON.parse(req.user.slice(req.user.indexOf('{'), req.user.lastIndexOf('}') + 1)) as {
      claims: { ref: string }[];
      documents: { ref: string; name: string; passages: string[] }[];
    };

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      NODE_ENV: 'test',
      AI_PRIMARY_PROVIDER: 'fake',
      AI_FALLBACK_PROVIDER: 'none',
      AI_EMBEDDING_PROVIDER: 'fake',
      BULLMQ_PREFIX: `test-evi-${randomUUID().slice(0, 8)}`,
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
    const [prisma, uow, cls] = [app.get(PrismaService), app.get(UnitOfWork), app.get(ClsService)];
    // The worker provides these; this app is the API, so the test builds them the same way.
    new EvidenceSuggester(
      executor,
      app.get(AiAccess, { strict: false }),
      prisma,
      uow,
      registry,
      new EvidencePassages(executor, uow, cls),
      cls,
    ).onModuleInit();
    indexer = new EmbeddingIndexer(executor, prisma, uow, new AiJobRegistry(), cls);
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
    const inA = await seedOffice('Evidence office A');
    manager = await inA('OFFICE_MANAGER');
    lawyer = await inA('LAWYER');
    senior = await inA('SENIOR_LAWYER');
    trainee = await inA('TRAINEE');
    colleague = await inA('LAWYER');
    admin = await inA('ADMIN');
    stranger = await (await seedOffice('Evidence office B'))('OFFICE_MANAGER');
    // Every claim: a quote of each document's first passage, an invented quote, and one missing item.
    providers.fake.define('EVIDENCE', (req: AiRequest) => {
      const { claims, documents } = material(req);
      const support = { strength: 'STRONG', rationale: 'It shows the payment.' };
      return {
        claims: claims.map(({ ref }) => ({
          claim: ref,
          evidence: [
            { document: 'D1', excerpt: 'The landlord forgave the whole debt', ...support },
            ...documents.slice(0, 3).map((doc) => ({
              document: doc.ref,
              excerpt: doc.passages[0]?.slice(0, 60) ?? '',
              ...support,
            })),
          ],
          missing: ['The bank statement of March'],
        })),
      };
    });
  }, 120_000);

  afterEach(() => providers.fake.requests.splice(0));

  afterAll(async () => {
    if (!raw) return;
    for (const table of [
      'evidenceSuggestion',
      'fileClaim',
      'documentChunk',
      'aiUsage',
      'aiJob',
      'caseTimelineEvent',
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

  it('should let file editors change claims, with audit and without the text in it', async () => {
    const fileId = await newFile();
    const claimId = await addClaim(fileId, 'The secret claim');
    await http('patch', lawyer, `${fileId}/claims/${claimId}`)
      .send({ text: 'Another secret', kind: 'DEFENSE' })
      .expect(200);
    const listed = await http('get', trainee, `${fileId}/claims`).expect(200);
    expect(listed.body.data).toEqual([
      expect.objectContaining({ id: claimId, kind: 'DEFENSE', text: 'Another secret' }),
    ]);
    // Seeing the file is not editing it.
    await http('post', trainee, `${fileId}/claims`).send({ kind: 'CLAIM', text: 'x' }).expect(403);
    await http('delete', trainee, `${fileId}/claims/${claimId}`).expect(403);
    await http('post', lawyer, `${fileId}/claims`).send({ kind: 'CLAIM', text: ' ' }).expect(400);
    await http('delete', lawyer, `${fileId}/claims/${claimId}`).expect(204);
    const audit = await raw.auditLog.findMany({ where: { entityId: claimId } });
    expect(audit.map((row) => row.action).sort()).toEqual(['CREATE', 'DELETE', 'UPDATE']);
    expect(JSON.stringify(audit)).not.toContain('secret');
  });

  it('should store checked suggestions, hide names from the provider and record the decision', async () => {
    const fileId = await newFile();
    const claimId = await addClaim(fileId, 'Layla Haddad paid the rent');
    const documentId = await newDocument(fileId, LETTER);
    const jobId = await suggest(trainee, fileId);
    expect(providers.fake.requests).toHaveLength(1);
    expect(providers.fake.requests[0]?.user).not.toContain('Haddad');
    const job = await raw.aiJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ status: 'SUCCEEDED', result: { suggestions: 2, dropped: 1 } });

    const suggestions = await list(trainee, fileId);
    // The invented quote is gone; the real one carries the name back.
    expect(suggestions).toEqual([
      expect.objectContaining({
        kind: 'SUPPORT',
        claimId,
        document: { id: documentId, name: 'Letter', versionNumber: 1 },
        excerpt: expect.stringContaining('Layla Haddad paid the'),
        status: 'PROPOSED',
      }),
      expect.objectContaining({ kind: 'MISSING', document: null, excerpt: null }),
    ]);
    const [support, missing] = suggestions as [Suggestion, Suggestion];
    const path = `${fileId}/evidence-suggestions`;
    await http('patch', trainee, `${path}/${support.id}`).send({ status: 'ACCEPTED' }).expect(403);
    await http('patch', lawyer, `${path}/${support.id}`).send({ status: 'PROPOSED' }).expect(400);
    const accepted = await http('patch', lawyer, `${path}/${support.id}`)
      .send({ status: 'ACCEPTED' })
      .expect(200);
    expect(accepted.body.data).toMatchObject({ status: 'ACCEPTED', decidedById: lawyer.userId });
    await http('patch', lawyer, `${path}/${missing.id}`).send({ status: 'REJECTED' }).expect(200);
    const events = await raw.caseTimelineEvent.findMany({
      where: { fileId, eventType: 'EVIDENCE_ACCEPTED' },
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sourceId: documentId, actorId: lawyer.userId });

    // A second run keeps the decisions and proposes neither the pair nor the item again.
    await suggest(lawyer, fileId);
    expect((await list(lawyer, fileId)).map((s) => [s.kind, s.status]).sort()).toEqual([
      ['MISSING', 'REJECTED'],
      ['SUPPORT', 'ACCEPTED'],
    ]);
    // Rewording the claim drops what nobody accepted.
    await http('patch', lawyer, `${fileId}/claims/${claimId}`)
      .send({ text: 'The rent of March was paid' })
      .expect(200);
    expect((await list(lawyer, fileId)).map((s) => s.status)).toEqual(['ACCEPTED']);
  });

  it('should count one request of many claims once against the quota', async () => {
    const fileId = await newFile();
    for (let i = 0; i < 6; i += 1) await addClaim(fileId, `Claim number ${i}`);
    await newDocument(fileId, LETTER);
    const before = new Date();
    await suggest(lawyer, fileId);
    const usage = await raw.aiUsage.findMany({
      where: { officeId: lawyer.officeId, feature: 'EVIDENCE', createdAt: { gte: before } },
      select: { partial: true },
    });
    expect(usage.map((row) => row.partial).sort()).toEqual([false, true]);
    expect(new Set((await list(lawyer, fileId)).map((s) => s.claimId)).size).toBe(6);
  });

  it('should keep confidential documents, and what a run learned from them, to their people', async () => {
    const fileId = await newFile();
    await addClaim(fileId);
    await newDocument(fileId, LETTER);
    const secret = await newDocument(fileId, 'The partner admitted the debt in a private memo.', {
      name: 'Secret memo',
      isConfidential: true,
    });
    // A colleague who sees the file but is not on it: the memo is neither sent nor mentioned.
    await suggest(senior, fileId);
    expect(providers.fake.requests).toHaveLength(1);
    expect(providers.fake.requests[0]?.user).not.toContain('Secret memo');
    expect(await list(senior, fileId)).toHaveLength(2);

    await suggest(lawyer, fileId);
    const own = await list(lawyer, fileId);
    const memo = own.find((s) => s.document?.id === secret);
    expect(memo).toBeDefined();
    expect(own).toHaveLength(3);
    expect(await list(manager, fileId)).toHaveLength(3);
    expect(await list(senior, fileId)).toEqual([]);
    await http('patch', senior, `${fileId}/evidence-suggestions/${memo?.id}`)
      .send({ status: 'ACCEPTED' })
      .expect(404);
    // The colleague's next run leaves the hidden proposals alone.
    await suggest(senior, fileId);
    expect(await list(senior, fileId)).toHaveLength(2);
    expect((await list(lawyer, fileId)).some((s) => s.id === memo?.id)).toBe(true);
  });

  it('should send the passages of a long document nearest to the claim', async () => {
    const fileId = await newFile();
    const claim = 'The tenant paid the March rent by bank transfer';
    await addClaim(fileId, claim);
    const filler = (n: number) => `Clause ${n} concerns the colour of the walls. `.repeat(90);
    const text = [
      ...Array.from({ length: 12 }, (_, n) => filler(n)),
      `${claim}. `.repeat(60),
      ...Array.from({ length: 12 }, (_, n) => filler(n + 20)),
    ].join('\n\n');
    const documentId = await newDocument(fileId, text);
    await app
      .get(TenantRunner)
      .run({ officeId: lawyer.officeId as OfficeId }, () =>
        indexer.run({ documentId }, new AbortController().signal),
      );
    // The fake's vectors are hashes, not meaning: the middle chunk is given the claim's own vector.
    await raw.$executeRaw`
      UPDATE document_chunks SET embedding = ${`[${fakeVector(claim).join(',')}]`}::vector
      WHERE document_id = ${documentId}::uuid AND char_start <= ${text.indexOf(claim)}
        AND char_end > ${text.indexOf(claim) + claim.length}`;
    await suggest(lawyer, fileId);
    const sent = material(providers.fake.requests.at(-1) as AiRequest).documents[0];
    expect(sent?.passages.join('\n')).toContain(claim);
    expect(sent?.passages.join('').length).toBeLessThanOrEqual(8_000);
  });

  it('should refuse a file without claims or text, an archived file, and an office with AI off', async () => {
    const fileId = await newFile();
    const ask = () =>
      http('post', lawyer, `${fileId}/evidence-suggestions`).send({ language: 'EN' });
    expect((await ask().expect(400)).body.error.code).toBe('VAL-001');
    await addClaim(fileId);
    await newDocument(fileId, null);
    expect((await ask().expect(422)).body.error.code).toBe('BIZ-020');
    await newDocument(fileId, LETTER);
    await suggest(lawyer, fileId);
    const [first] = await list(lawyer, fileId);
    await raw.legalFile.update({ where: { id: fileId }, data: { status: 'ARCHIVED' } });
    const archived = await http('patch', lawyer, `${fileId}/evidence-suggestions/${first?.id}`)
      .send({ status: 'ACCEPTED' })
      .expect(422);
    expect(archived.body.error.code).toBe('BIZ-007');
    const where = { officeId: lawyer.officeId };
    await raw.officeSettings.update({ where, data: { enableAi: false } });
    try {
      expect((await ask().expect(403)).body.error.code).toBe('AI-005');
    } finally {
      await raw.officeSettings.update({ where, data: { enableAi: true } });
    }
  });

  it('should answer 404 for another office, and for rows of another file', async () => {
    const fileId = await newFile();
    const claimId = await addClaim(fileId);
    await newDocument(fileId, LETTER);
    await suggest(lawyer, fileId);
    const [first] = await list(lawyer, fileId);
    const other = await newFile('Other file');
    const calls = [
      () => http('get', stranger, `${fileId}/claims`),
      () => http('post', stranger, `${fileId}/claims`).send({ kind: 'CLAIM', text: 'x' }),
      () => http('patch', stranger, `${fileId}/claims/${claimId}`).send({ text: 'x' }),
      () => http('delete', stranger, `${fileId}/claims/${claimId}`),
      () => http('post', stranger, `${fileId}/evidence-suggestions`).send({ language: 'EN' }),
      () => http('get', stranger, `${fileId}/evidence-suggestions`),
      () =>
        http('patch', stranger, `${fileId}/evidence-suggestions/${first?.id}`).send({
          status: 'ACCEPTED',
        }),
      () =>
        http('patch', lawyer, `${other}/evidence-suggestions/${first?.id}`).send({
          status: 'ACCEPTED',
        }),
      () => http('delete', lawyer, `${other}/claims/${claimId}`),
      // A lawyer of the office who is not on the file.
      () => http('post', colleague, `${fileId}/claims`).send({ kind: 'CLAIM', text: 'x' }),
      () => http('get', colleague, `${fileId}/evidence-suggestions`),
    ];
    for (const call of calls) {
      const { status, body } = await call();
      expect([status, body.error.code]).toEqual([404, 'RES-001']);
    }
    expect(await raw.fileClaim.count({ where: { id: claimId } })).toBe(1);
  });

  it('should refuse a role without AI or edit rights, and bodies out of bounds', async () => {
    const fileId = await newFile();
    const path = `${fileId}/evidence-suggestions`;
    await http('post', admin, path).send({ language: 'EN' }).expect(403);
    await http('get', admin, path).expect(403);
    await http('post', admin, `${fileId}/claims`).send({ kind: 'CLAIM', text: 'x' }).expect(403);
    await http('post', lawyer, path).send({ language: 'FR' }).expect(400);
    await http('post', lawyer, `${fileId}/claims`)
      .send({ kind: 'CLAIM', text: 'x'.repeat(1001) })
      .expect(400);
  });

  it('should settle a pair proposed by two runs with one decision, which can be reversed', async () => {
    const fileId = await newFile();
    await addClaim(fileId);
    await newDocument(fileId, LETTER);
    await newDocument(fileId, 'A private memo about the rent of March.', { isConfidential: true });
    await suggest(lawyer, fileId);
    await suggest(senior, fileId);
    const path = `${fileId}/evidence-suggestions`;
    const [own] = await list(senior, fileId);
    const copies = (await list(lawyer, fileId)).filter((s) => s.document?.id === own?.document?.id);
    expect(copies).toHaveLength(2);
    for (const status of ['ACCEPTED', 'REJECTED']) {
      await http('patch', senior, `${path}/${own?.id}`).send({ status }).expect(200);
      const left = (await list(lawyer, fileId)).filter((s) => s.document?.id === own?.document?.id);
      expect(left.map((s) => [s.id, s.status])).toEqual([[own?.id, status]]);
    }
  });

  it('should keep what is stored when a run fails', async () => {
    const fileId = await newFile();
    await addClaim(fileId);
    await newDocument(fileId, LETTER);
    await suggest(lawyer, fileId);
    const before = await list(lawyer, fileId);
    providers.fake.script({ text: 'not json' }, { text: 'still not json' });
    await expect(suggest(lawyer, fileId)).rejects.toThrow();
    expect(await list(lawyer, fileId)).toEqual(before);
  });

  it('should refuse a support without its excerpt in the database', async () => {
    const fileId = await newFile();
    const claimId = await addClaim(fileId);
    await expect(
      raw.evidenceSuggestion.create({
        data: {
          officeId: lawyer.officeId,
          fileId,
          claimId,
          kind: 'SUPPORT',
          rationale: 'x',
          language: 'EN',
          provider: 'fake',
          model: 'fake-1',
          promptVersion: 'v1',
          createdById: lawyer.userId,
        },
      }),
    ).rejects.toThrow('evidence_suggestions_kind_check');
  });
});
