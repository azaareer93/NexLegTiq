import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';

import { EmbeddingIndexer } from './embedding-indexer';
import { AppModule } from '../../app/app.module';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { AppConfig } from '../../config/app-config';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { PrismaClient } from '../../generated/prisma/client';
import { backfillEmbeddings } from '../../maintenance/backfill-embeddings';
import { AiExecutor } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import { AiProviders } from '../ai/ai-providers';
import { fakeVector } from '../ai/providers/fake.provider';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

interface Seeded {
  officeId: string;
  fileId: string;
  documentId: string;
}

const LEASE =
  'Layla Haddad signed the lease of the shop in Ramallah. The tenant stopped paying rent in March.';
const LABOUR = 'The employee was dismissed without notice and claims end-of-service gratuity.';

/** D-271 on real PostgreSQL + pgvector with the fake embedding provider (never a real one in CI). */
describe('Embeddings (integration)', () => {
  let app: INestApplication;
  let raw: PrismaClient;
  let prisma: PrismaService;
  let tenant: TenantRunner;
  let indexer: EmbeddingIndexer;
  let providers: AiProviders;
  let a: Seeded;
  let b: Seeded;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };
  const signal = new AbortController().signal;

  async function seed(name: string, text: string, enableAi = true): Promise<Seeded> {
    const office = await raw.office.create({
      data: { name, settings: { create: { enableAi } }, subscriptions: liveSubscription() },
    });
    officeIds.push(office.id);
    const lawyer = await raw.user.create({
      data: {
        officeId: office.id,
        fullName: 'Layla Haddad',
        email: `emb-${randomUUID()}@example.test`,
        passwordHash: '!',
        role: 'LAWYER',
      },
    });
    const file = await raw.legalFile.create({
      data: {
        officeId: office.id,
        fileNumber: `EMB-${randomUUID()}`,
        title: 'Rent claim',
        description: 'Unpaid rent of a shop',
        fileType: 'LITIGATION',
        responsibleLawyerId: lawyer.id,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    const stored = {
      originalFilename: 'claim.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024n,
      checksumSha256: 'a'.repeat(64),
      storageKey: `${office.id}/${file.id}/${randomUUID()}.pdf`,
    };
    const document = await raw.document.create({
      data: {
        officeId: office.id,
        fileId: file.id,
        name: 'Statement of claim',
        status: 'READY',
        documentType: 'PLEADING',
        ...stored,
        uploadedById: lawyer.id,
      },
    });
    await raw.documentVersion.create({
      data: {
        officeId: office.id,
        documentId: document.id,
        versionNumber: 1,
        createdById: lawyer.id,
        ...stored,
      },
    });
    await raw.documentText.create({
      data: { officeId: office.id, documentId: document.id, versionNumber: 1, text },
    });
    return { officeId: office.id, fileId: file.id, documentId: document.id };
  }

  const inOffice = <T>(office: Seeded, work: () => Promise<T>) =>
    tenant.run({ officeId: office.officeId as OfficeId }, work);

  const embed = (office: Seeded, data: Record<string, unknown>) =>
    inOffice(office, () => indexer.run(data, signal));

  /** The office's chunks nearest to `text`, by cosine distance, through the scoped client. */
  const nearest = (office: Seeded, text: string) =>
    inOffice(
      office,
      () =>
        prisma.db.$queryRaw<{ document_id: string }[]>`
        SELECT document_id FROM document_chunks
        WHERE office_id = ${office.officeId}::uuid
        ORDER BY embedding <=> ${`[${fakeVector(text).join(',')}]`}::vector LIMIT 5`,
    );

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      AI_PRIMARY_PROVIDER: 'fake',
      AI_FALLBACK_PROVIDER: 'none',
      AI_EMBEDDING_PROVIDER: 'fake',
      BULLMQ_PREFIX: `test-emb-${randomUUID().slice(0, 8)}`,
    });
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ bufferLogs: true });
    await app.init();
    prisma = app.get(PrismaService);
    // unscoped: fixtures for several offices and checks across them.
    raw = prisma.unscoped();
    tenant = app.get(TenantRunner);
    providers = app.get(AiProviders, { strict: false });
    // The worker provides the indexer; this app is the API, so the test builds it the same way.
    indexer = new EmbeddingIndexer(
      app.get(AiExecutor, { strict: false }),
      prisma,
      app.get(UnitOfWork),
      new AiJobRegistry(),
      app.get(ClsService),
    );
    a = await seed('Embeddings office A', LEASE);
    b = await seed('Embeddings office B', LABOUR);
  });

  afterAll(async () => {
    if (officeIds.length > 0) {
      const where = { officeId: { in: officeIds } };
      await raw.documentChunk.deleteMany({ where });
      await raw.fileEmbedding.deleteMany({ where });
      await raw.aiUsage.deleteMany({ where });
      await raw.documentText.deleteMany({ where });
      await raw.documentVersion.deleteMany({ where });
      await raw.document.deleteMany({ where });
      await raw.legalFile.deleteMany({ where });
      await raw.user.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.officeSettings.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
    }
    await app.close();
    process.env = savedEnv;
  });

  it('should chunk, redact, embed and store a document, record usage, and skip it the second time', async () => {
    await expect(embed(a, { documentId: a.documentId })).resolves.toEqual({ chunks: 1 });
    const rows = await raw.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM document_chunks
      WHERE document_id = ${a.documentId}::uuid AND embedding IS NOT NULL`;
    expect(rows[0]?.n).toBe(1);
    // The provider saw the redacted text, never the lawyer's name (D-131).
    expect(providers.fakeEmbeddings.embedded.at(-1)).toContain('[PARTY_1]');
    expect(providers.fakeEmbeddings.embedded.join(' ')).not.toContain('Haddad');
    const usage = await raw.aiUsage.findFirst({
      where: { officeId: a.officeId, feature: 'EMBEDDING' },
    });
    expect(usage).toMatchObject({ partial: true, model: 'fake-embedding', userId: null });
    await expect(embed(a, { documentId: a.documentId })).resolves.toEqual({ skipped: 1 });
  });

  it("should find the office's own chunks by meaning, never another office's", async () => {
    await embed(b, { documentId: b.documentId });
    const embeddedA = providers.fakeEmbeddings.embedded.find((text) => text.includes('Ramallah'));
    const embeddedB = providers.fakeEmbeddings.embedded.find((text) => text.includes('dismissed'));
    expect((await nearest(a, embeddedA ?? ''))[0]?.document_id).toBe(a.documentId);
    // B's own text, asked in office A: only A's chunk can come back.
    expect(await nearest(a, embeddedB ?? '')).toEqual([{ document_id: a.documentId }]);
    const seenByA = await inOffice(a, () =>
      prisma.db.documentChunk.findMany({ select: { documentId: true } }),
    );
    expect(seenByA.map((row) => row.documentId)).toEqual([a.documentId]);
  });

  it('should embed the file profile once and recompute it only when it changes', async () => {
    await expect(embed(a, { fileId: a.fileId })).resolves.toEqual({ files: 1 });
    await expect(embed(a, { fileId: a.fileId })).resolves.toEqual({ skipped: 1 });
    await raw.legalFile.update({ where: { id: a.fileId }, data: { title: 'Rent and eviction' } });
    await expect(embed(a, { fileId: a.fileId })).resolves.toEqual({ files: 1 });
    const [row] = await raw.$queryRaw<{ dims: number }[]>`
      SELECT vector_dims(embedding) AS dims FROM file_embeddings WHERE file_id = ${a.fileId}::uuid`;
    expect(row?.dims).toBe(1536);
  });

  it('should give an office with AI switched off no embeddings', async () => {
    const off = await seed('Embeddings office off', LEASE, false);
    await expect(embed(off, { documentId: off.documentId })).resolves.toEqual({ skipped: 1 });
    await expect(embed(off, { fileId: off.fileId })).resolves.toEqual({ skipped: 1 });
    expect(await raw.documentChunk.count({ where: { officeId: off.officeId } })).toBe(0);
    expect(await raw.fileEmbedding.count({ where: { officeId: off.officeId } })).toBe(0);
  });

  it('should queue only missing work in the backfill, office by office, and nothing once done', async () => {
    const c = await seed('Embeddings office C', LABOUR);
    const queue = { document: jest.fn(), file: jest.fn() };
    const deps = {
      prisma,
      tenant,
      queue,
      config: app.get(AppConfig),
      logger: { info: jest.fn() },
    };
    await backfillEmbeddings(deps);
    expect(queue.document).toHaveBeenCalledWith(c.documentId);
    expect(queue.file).toHaveBeenCalledWith(c.fileId);
    // A's document and file are embedded already.
    expect(queue.document).not.toHaveBeenCalledWith(a.documentId);
    expect(queue.file).not.toHaveBeenCalledWith(a.fileId);
    await embed(c, { documentId: c.documentId });
    await embed(c, { fileId: c.fileId });
    queue.document.mockClear();
    queue.file.mockClear();
    await backfillEmbeddings(deps);
    expect(queue.document).not.toHaveBeenCalledWith(c.documentId);
    expect(queue.file).not.toHaveBeenCalledWith(c.fileId);
  });

  it("should never touch another office's document or file from a job of this office", async () => {
    const before = await raw.documentChunk.count({ where: { documentId: a.documentId } });
    await expect(embed(b, { documentId: a.documentId })).resolves.toEqual({ removed: 0 });
    await expect(embed(b, { fileId: a.fileId })).resolves.toEqual({ removed: 0 });
    expect(await raw.documentChunk.count({ where: { documentId: a.documentId } })).toBe(before);
  });

  it('should embed a long document in batches, in order, and never index a document of a deleted file', async () => {
    const long = await seed(
      'Embeddings office long',
      Array.from({ length: 40_000 }, (_, i) => `w${i}`).join(' '),
    );
    const calls = jest.spyOn(providers.fakeEmbeddings, 'embed');
    const result = (await embed(long, { documentId: long.documentId })) as { chunks: number };
    expect(result.chunks).toBeGreaterThan(64);
    expect(calls).toHaveBeenCalledTimes(Math.ceil(result.chunks / 64));
    const rows = await raw.$queryRaw<{ chunk_index: number; char_start: number; nulls: number }[]>`
      SELECT chunk_index, char_start, (embedding IS NULL)::int AS nulls FROM document_chunks
      WHERE document_id = ${long.documentId}::uuid ORDER BY chunk_index`;
    expect(rows.map((row) => row.chunk_index)).toEqual([...Array(result.chunks).keys()]);
    expect(
      rows.every(
        (row, i) => row.nulls === 0 && (i === 0 || row.char_start > (rows[i - 1]?.char_start ?? 0)),
      ),
    ).toBe(true);
    calls.mockRestore();
    // The file is deleted: its documents are not indexed again (D-271).
    await raw.legalFile.update({ where: { id: long.fileId }, data: { deletedAt: new Date() } });
    await raw.documentChunk.deleteMany({ where: { documentId: long.documentId } });
    await expect(embed(long, { documentId: long.documentId })).resolves.toEqual({ removed: 0 });
  });

  it("should remove a deleted document's chunks, and cascade a purged document and file", async () => {
    await raw.document.update({ where: { id: b.documentId }, data: { deletedAt: new Date() } });
    await expect(embed(b, { documentId: b.documentId })).resolves.toEqual({ removed: 1 });
    await embed(a, { fileId: a.fileId });
    await raw.documentText.deleteMany({ where: { documentId: a.documentId } });
    await raw.documentVersion.deleteMany({ where: { documentId: a.documentId } });
    await raw.document.delete({ where: { id: a.documentId } });
    await raw.legalFile.delete({ where: { id: a.fileId } });
    expect(await raw.documentChunk.count({ where: { officeId: a.officeId } })).toBe(0);
    expect(await raw.fileEmbedding.count({ where: { officeId: a.officeId } })).toBe(0);
  });
});
