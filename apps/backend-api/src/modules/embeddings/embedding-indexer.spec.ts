import type { ClsService } from 'nestjs-cls';

import { EmbeddingIndexer, profileText } from './embedding-indexer';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { AiExecutor } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';

jest.mock('../ai-summaries/redaction-context', () => ({
  fileRedactionContext: jest.fn().mockResolvedValue({ names: ['Layla Haddad'] }),
}));

const OFFICE = '01900000-0000-7000-8000-0000000000aa';
const DOC = '01900000-0000-7000-8000-0000000000d1';
const FILE = '01900000-0000-7000-8000-0000000000f1';
const signal = new AbortController().signal;
const PROFILE = {
  title: 'Rent claim',
  description: 'Unpaid rent',
  type: { nameEn: 'Litigation', nameAr: 'تقاضي' },
  subType: null,
  parties: [
    { partyType: 'PLAINTIFF', roleLabel: 'Landlord' },
    { partyType: 'DEFENDANT', roleLabel: null },
  ],
};

const DEFAULTS = {
  model: 'm1' as string | null,
  document: { fileId: FILE, currentVersion: 2 } as object | null,
  text: { text: 'Some document text.', updatedAt: new Date(0) } as object | null,
  done: 0,
  file: PROFILE as object | null,
  existing: null as { sourceHash: string } | null,
  locked: true,
  officeId: OFFICE as string | undefined,
};

function setup(options: Partial<typeof DEFAULTS> = {}) {
  const { model, document, text, done, file, existing, locked, officeId } = {
    ...DEFAULTS,
    ...options,
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue(locked ? [{ '?column?': 1 }] : []),
    $executeRaw: jest.fn().mockResolvedValue(1),
    documentChunk: { deleteMany: jest.fn() },
    fileEmbedding: { upsert: jest.fn().mockResolvedValue({ id: 'e1' }) },
  };
  const db = {
    document: { findFirst: jest.fn().mockResolvedValue(document) },
    documentText: { findFirst: jest.fn().mockResolvedValue(text) },
    documentChunk: {
      count: jest.fn().mockResolvedValue(done),
      deleteMany: jest.fn().mockResolvedValue({ count: 3 }),
    },
    legalFile: { findFirst: jest.fn().mockResolvedValue(file) },
    fileEmbedding: {
      findFirst: jest.fn().mockResolvedValue(existing),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const executor = {
    embeddingModel: model,
    embed: jest.fn(({ texts }: { texts: string[] }) =>
      Promise.resolve({ vectors: texts.map(() => [0.1, 0.2]), model }),
    ),
  };
  const uow = { run: jest.fn((work: (t: typeof tx) => unknown) => work(tx)) };
  const registry = new AiJobRegistry();
  const indexer = new EmbeddingIndexer(
    executor as unknown as AiExecutor,
    { db } as unknown as PrismaService,
    uow as unknown as UnitOfWork,
    registry,
    { get: () => officeId } as unknown as ClsService<RequestContext>,
  );
  return { indexer, db, tx, executor, registry };
}

describe('profileText (D-271)', () => {
  it('should list title, type, sub-type, description and sorted party roles, skipping blanks', () => {
    expect(profileText(PROFILE as never)).toBe(
      'Rent claim\nLitigation / تقاضي\nUnpaid rent\nDEFENDANT, PLAINTIFF (Landlord)',
    );
    expect(
      profileText({
        ...PROFILE,
        description: null,
        subType: { nameEn: 'Lease', nameAr: 'إيجار' },
        parties: [],
      } as never),
    ).toBe('Rent claim\nLitigation / تقاضي\nLease / إيجار');
  });
});

describe('EmbeddingIndexer (D-271)', () => {
  it('should register the embed job as a system job', () => {
    const { indexer, registry } = setup();
    indexer.onModuleInit();
    expect(registry.system('embed')).toBeDefined();
  });

  it('should refuse invalid job data and skip when embeddings are off', async () => {
    await expect(setup().indexer.run({}, signal)).rejects.toThrow();
    await expect(setup().indexer.run({ documentId: 'x' }, signal)).rejects.toThrow();
    await expect(setup({ model: null }).indexer.run({ documentId: DOC }, signal)).resolves.toEqual({
      skipped: 1,
    });
  });

  it('should skip an office without AI and rethrow anything else', async () => {
    const off = setup();
    off.executor.embed.mockRejectedValueOnce(new AppException('AI-005', 'off'));
    await expect(off.indexer.run({ documentId: DOC }, signal)).resolves.toEqual({ skipped: 1 });
    const down = setup();
    down.executor.embed.mockRejectedValueOnce(new AppException('AI-001', 'down'));
    await expect(down.indexer.run({ documentId: DOC }, signal)).rejects.toMatchObject({
      code: 'AI-001',
    });
  });

  describe('documents', () => {
    it('should replace the chunks of a live document with one insert per batch', async () => {
      const { indexer, tx, executor } = setup();
      await expect(indexer.run({ documentId: DOC }, signal)).resolves.toEqual({ chunks: 1 });
      expect(executor.embed).toHaveBeenCalledWith({
        texts: ['Some document text.'],
        redactionContext: { names: ['Layla Haddad'] },
        signal,
      });
      expect(tx.documentChunk.deleteMany).toHaveBeenCalledWith({ where: { documentId: DOC } });
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it('should remove the chunks of a missing document, one without text, or blank text', async () => {
      for (const options of [
        { document: null },
        { text: null },
        { text: { text: '  \n', updatedAt: new Date() } },
      ]) {
        const { indexer, db } = setup(options);
        await expect(indexer.run({ documentId: DOC }, signal)).resolves.toEqual({ removed: 3 });
        expect(db.documentChunk.deleteMany).toHaveBeenCalledWith({ where: { documentId: DOC } });
      }
    });

    it('should skip work already done and report a lock lost to a delete or new version', async () => {
      const done = setup({ done: 1 });
      await expect(done.indexer.run({ documentId: DOC }, signal)).resolves.toEqual({ skipped: 1 });
      expect(done.executor.embed).not.toHaveBeenCalled();
      const lost = setup({ locked: false });
      await expect(lost.indexer.run({ documentId: DOC }, signal)).resolves.toEqual({
        superseded: 1,
      });
      expect(lost.tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('should fail as unavailable when the provider returns fewer vectors, and need an office', async () => {
      const short = setup();
      short.executor.embed.mockResolvedValueOnce({ vectors: [], model: 'm1' });
      await expect(short.indexer.run({ documentId: DOC }, signal)).rejects.toMatchObject({
        code: 'AI-001',
      });
      await expect(
        setup({ officeId: undefined }).indexer.run({ documentId: DOC }, signal),
      ).rejects.toThrow('No office');
    });
  });

  describe('files', () => {
    it('should upsert the profile vector of a live file', async () => {
      const { indexer, tx } = setup();
      await expect(indexer.run({ fileId: FILE }, signal)).resolves.toEqual({ files: 1 });
      expect(tx.fileEmbedding.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ fileId: FILE, model: 'm1', officeId: OFFICE }),
        }),
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    });

    it('should remove the vector of a deleted file, skip an unchanged one and report a lost lock', async () => {
      const gone = setup({ file: null });
      await expect(gone.indexer.run({ fileId: FILE }, signal)).resolves.toEqual({ removed: 1 });
      const first = setup();
      await first.indexer.run({ fileId: FILE }, signal);
      const hash = (
        first.tx.fileEmbedding.upsert.mock.calls[0]?.[0] as { create: { sourceHash: string } }
      ).create.sourceHash;
      const same = setup({ existing: { sourceHash: hash } });
      await expect(same.indexer.run({ fileId: FILE }, signal)).resolves.toEqual({ skipped: 1 });
      expect(same.executor.embed).not.toHaveBeenCalled();
      const lost = setup({ locked: false });
      await expect(lost.indexer.run({ fileId: FILE }, signal)).resolves.toEqual({ superseded: 1 });
    });
  });
});
