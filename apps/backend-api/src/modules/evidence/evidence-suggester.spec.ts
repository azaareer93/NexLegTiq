import type { ClsService } from 'nestjs-cls';

import type { EvidencePassages } from './evidence-passages';
import { EvidenceSuggester } from './evidence-suggester';
import type { RequestContext } from '../../common/context/request-context';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { AiAccess } from '../ai/ai-access';
import type { AiExecutor, ExecuteOptions } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';

const FILE = '01920000-0000-7000-8000-000000000001';
const DOC = '01920000-0000-7000-8000-000000000002';
const CONTEXT = { aiJobId: 'j1', userId: 'u1', signal: new AbortController().signal };
const FIELDS = { fileId: FILE, language: 'EN', documentIds: [DOC], seesConfidential: true };
const TEXT = 'The tenant paid the March rent on time.';

const claim = (n: number) => ({ id: `claim-${n}`, kind: 'CLAIM', text: `Claim ${n}` });

/** Every claim of the call supported by D1 and missing one receipt. */
const answer = ({ prompt }: ExecuteOptions<unknown>) => ({
  value: {
    claims: [...prompt.user.matchAll(/"ref":"(C\d+)"/g)].map(([, ref]) => ({
      claim: ref,
      evidence: [{ document: 'D1', excerpt: TEXT, strength: 'STRONG', rationale: 'It says so' }],
      missing: ['A receipt'],
    })),
  },
  provider: 'fake',
  model: 'fake-1',
  promptVersion: 'evidence-suggestions.v1',
});

function setup({
  claims = [claim(1)],
  documents = [{ id: DOC, name: 'Letter', currentVersion: 2, isConfidential: false }],
  text = TEXT,
  officeId = 'o1' as string | null,
} = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{}]),
    fileClaim: { findMany: jest.fn().mockResolvedValue(claims) },
    evidenceSuggestion: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
  };
  const db = {
    legalFile: {
      findFirst: jest.fn().mockResolvedValue({ id: FILE }),
      findFirstOrThrow: jest.fn().mockResolvedValue({
        responsibleLawyer: { fullName: 'Lawyer' },
        clients: [],
        parties: [],
        teamMembers: [],
        witnesses: [],
      }),
    },
    fileClaim: { findMany: jest.fn().mockResolvedValue(claims) },
    document: { findMany: jest.fn().mockResolvedValue(documents) },
    documentText: { findMany: jest.fn().mockResolvedValue([{ documentId: DOC, text }]) },
    aiSummary: {
      findMany: jest.fn().mockResolvedValue([{ sourceId: DOC, summary: 'A rent letter.' }]),
    },
  };
  const executor = {
    execute: jest.fn((options: ExecuteOptions<unknown>) => Promise.resolve(answer(options))),
  };
  const access = { assertQuota: jest.fn() };
  const registry = new AiJobRegistry();
  const passages = { select: jest.fn().mockResolvedValue(new Map([[DOC, [text]]])) };
  const service = new EvidenceSuggester(
    executor as unknown as AiExecutor,
    access as unknown as AiAccess,
    { db } as unknown as PrismaService,
    { run: (work: (t: typeof tx) => unknown) => work(tx) } as unknown as UnitOfWork,
    registry,
    passages as unknown as EvidencePassages,
    { get: () => officeId } as unknown as ClsService<RequestContext>,
  );
  service.onModuleInit();
  return { service, registry, executor, access, db, tx };
}

describe('EvidenceSuggester (D-281)', () => {
  it('should store supports and missing evidence as proposals of the version read', async () => {
    const { registry, executor, access, tx } = setup();
    await expect(registry.get('evidence-suggestions')?.(FIELDS, CONTEXT)).resolves.toEqual({
      suggestions: 2,
      dropped: 0,
    });
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(executor.execute.mock.calls[0]?.[0]).toMatchObject({
      feature: 'EVIDENCE',
      partial: false,
      cacheKey: ['job-j1', expect.any(String)],
      prompt: { user: expect.stringContaining('A rent letter.') },
    });
    expect(access.assertQuota).not.toHaveBeenCalled();
    expect(tx.evidenceSuggestion.deleteMany).toHaveBeenCalledWith({
      where: { fileId: FILE, status: 'PROPOSED', claimId: { in: ['claim-1'] } },
    });
    expect(tx.evidenceSuggestion.createMany.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({
        kind: 'SUPPORT',
        claimId: 'claim-1',
        documentId: DOC,
        versionNumber: 2,
        isConfidential: false,
        createdById: 'u1',
        aiJobId: 'j1',
      }),
      expect.objectContaining({ kind: 'MISSING', rationale: 'A receipt' }),
    ]);
  });

  it('should ask five claims at a time and count the request once', async () => {
    const claims = Array.from({ length: 23 }, (_, i) => claim(i + 1));
    const { service, executor, access } = setup({ claims });
    await expect(service.run({ ...FIELDS, language: 'AR' }, CONTEXT)).resolves.toEqual({
      suggestions: 46,
      dropped: 0,
    });
    const calls = executor.execute.mock.calls.map(([options]) => options);
    expect(calls.map((c) => c.partial)).toEqual([false, true, true, true, true]);
    expect(new Set(calls.map((c) => c.cacheKey?.[1])).size).toBe(5);
    expect(access.assertQuota).toHaveBeenCalledTimes(1);
  });

  it("should mark a run that read a confidential document, and leave others' confidential proposals", async () => {
    const { service, tx } = setup({
      documents: [{ id: DOC, name: 'Memo', currentVersion: 1, isConfidential: true }],
    });
    await service.run({ ...FIELDS, seesConfidential: false }, CONTEXT);
    expect(tx.evidenceSuggestion.deleteMany).toHaveBeenCalledWith({
      where: {
        fileId: FILE,
        status: 'PROPOSED',
        claimId: { in: ['claim-1'] },
        OR: [{ isConfidential: false }, { createdById: 'u1' }],
      },
    });
    expect(tx.evidenceSuggestion.createMany.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({ kind: 'SUPPORT', isConfidential: true }),
      expect.objectContaining({ kind: 'MISSING', isConfidential: true }),
    ]);
  });

  it('should skip pairs already decided and claims deleted or reworded meanwhile', async () => {
    const { service, tx } = setup({ claims: [claim(1), claim(2), claim(3)] });
    tx.fileClaim.findMany.mockResolvedValue([claim(1), { ...claim(2), text: 'Reworded' }]);
    tx.evidenceSuggestion.findMany.mockResolvedValue([{ claimId: 'claim-1', documentId: DOC }]);
    await service.run(FIELDS, CONTEXT);
    expect(tx.evidenceSuggestion.createMany.mock.calls[0]?.[0].data).toEqual([
      expect.objectContaining({ kind: 'MISSING', claimId: 'claim-1' }),
    ]);
  });

  it('should reuse a cached answer on a retry only while claims and documents are the same', async () => {
    const { service, executor, db } = setup();
    await service.run(FIELDS, CONTEXT);
    await service.run(FIELDS, CONTEXT);
    db.fileClaim.findMany.mockResolvedValue([{ ...claim(1), id: 'claim-9' }]);
    await service.run(FIELDS, CONTEXT);
    const [first, retry, other] = executor.execute.mock.calls.map(([o]) => o.cacheKey?.[1]);
    expect(retry).toBe(first);
    expect(other).not.toBe(first);
  });

  it('should not propose a missing item again in the same words', async () => {
    const { service, tx } = setup();
    tx.evidenceSuggestion.findMany.mockResolvedValue([
      { claimId: 'claim-1', documentId: null, rationale: 'A receipt' },
    ]);
    await expect(service.run(FIELDS, CONTEXT)).resolves.toMatchObject({ suggestions: 1 });
  });

  it('should pay nothing without claims, and fail without a document to read', async () => {
    const none = setup({ claims: [] });
    await expect(none.service.run(FIELDS, CONTEXT)).resolves.toEqual({ suggestions: 0 });
    expect(none.executor.execute).not.toHaveBeenCalled();
    const noText = setup();
    noText.db.documentText.findMany.mockResolvedValue([]);
    for (const { service } of [setup({ documents: [] }), setup({ text: '  ' }), noText]) {
      await expect(service.run(FIELDS, CONTEXT)).rejects.toMatchObject({ code: 'BIZ-020' });
    }
  });

  it('should store nothing for a deleted file, and never without an office', async () => {
    const before = setup();
    before.db.legalFile.findFirst.mockResolvedValue(null);
    await expect(before.service.run(FIELDS, CONTEXT)).rejects.toMatchObject({ code: 'RES-001' });
    const during = setup();
    during.tx.$queryRaw.mockResolvedValue([]);
    await expect(during.service.run(FIELDS, CONTEXT)).resolves.toMatchObject({ suggestions: 0 });
    expect(during.tx.evidenceSuggestion.deleteMany).not.toHaveBeenCalled();
    const noOffice = setup({ officeId: null });
    await expect(noOffice.service.run(FIELDS, CONTEXT)).rejects.toThrow('No office');
  });
});
