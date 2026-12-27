import type { ClsService } from 'nestjs-cls';

import { ContractAnalyzer } from './contract-analyzer';
import type { RequestContext } from '../../common/context/request-context';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { AiAccess } from '../ai/ai-access';
import type { AiExecutor } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import { ContractAnalysisOutputSchema } from '../ai/prompts/contract-analysis.v1';

const TEXT =
  'The buyer pays a penalty of 50% of the price for any delay. Payment is due in 90 days.';
const ANALYSIS = {
  riskScore: 72,
  riskLevel: 'HIGH',
  clauses: [
    {
      title: 'Penalty',
      excerpt: 'pays a penalty of 50% of the price',
      risk: 'HIGH',
      explanation: 'Disproportionate.',
    },
    { title: 'Invented', excerpt: 'the seller may never terminate', risk: 'LOW', explanation: 'x' },
  ],
  missingClauses: ['Governing law'],
  recommendations: ['Cap the penalty.'],
};
const CONTEXT = { aiJobId: 'j1', userId: 'u1', signal: new AbortController().signal };
const FIELDS = {
  documentId: '01920000-0000-7000-8000-000000000001',
  versionNumber: 2,
  language: 'EN',
};
const FILE = {
  responsibleLawyer: { fullName: 'Lawyer' },
  clients: [],
  parties: [],
  teamMembers: [],
  witnesses: [],
};
const P2002 = Object.assign(new Error('unique'), {
  name: 'PrismaClientKnownRequestError',
  code: 'P2002',
});

function setup({
  document = { fileId: 'f1', currentVersion: 2, file: { jurisdiction: 'JORDAN' } } as object | null,
  existing = null as object | null,
  text = TEXT as string | null,
  create = jest.fn().mockResolvedValue({ id: 'c1' }),
} = {}) {
  const tx = {
    contractAnalysis: {
      create,
      aggregate: jest.fn().mockResolvedValue({ _max: { regeneration: 1 } }),
    },
  };
  const db = {
    document: { findFirst: jest.fn().mockResolvedValue(document) },
    contractAnalysis: { findFirst: jest.fn().mockResolvedValue(existing) },
    documentText: { findFirst: jest.fn().mockResolvedValue(text === null ? null : { text }) },
    legalFile: { findFirstOrThrow: jest.fn().mockResolvedValue(FILE) },
  };
  const executor = {
    execute: jest.fn().mockImplementation(({ schema }: { schema: unknown }) =>
      Promise.resolve({
        value:
          schema === ContractAnalysisOutputSchema
            ? ContractAnalysisOutputSchema.parse(ANALYSIS)
            : { clauses: ANALYSIS.clauses, coveredTopics: ['payment'] },
        provider: 'fake',
        model: 'fake-1',
        promptVersion: 'contract-analysis.v1',
        cached: false,
      }),
    ),
  };
  const access = { assertQuota: jest.fn() };
  const registry = new AiJobRegistry();
  const service = new ContractAnalyzer(
    executor as unknown as AiExecutor,
    access as unknown as AiAccess,
    { db } as unknown as PrismaService,
    { run: (work: (t: unknown) => unknown) => work(tx) } as unknown as UnitOfWork,
    registry,
    { get: () => 'o1' } as unknown as ClsService<RequestContext>,
  );
  service.onModuleInit();
  return { service, registry, executor, access, tx, db };
}

describe('ContractAnalyzer (D-282)', () => {
  it('should register its job, analyse a short contract in one counted call and drop invented excerpts', async () => {
    const { registry, executor, access, tx } = setup();
    await expect(registry.get('analyze-contract')?.(FIELDS, CONTEXT)).resolves.toEqual({
      analysisId: 'c1',
      droppedClauses: 1,
    });
    expect(executor.execute).toHaveBeenCalledTimes(1);
    const options = executor.execute.mock.calls[0]?.[0] as {
      feature: string;
      prompt: { system: string };
    };
    expect(options.feature).toBe('CONTRACT_ANALYSIS');
    expect(options.prompt.system).toContain('Jordan');
    expect(access.assertQuota).not.toHaveBeenCalled();
    expect(tx.contractAnalysis.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        officeId: 'o1',
        jurisdiction: 'JORDAN',
        riskScore: 72,
        clauses: [ANALYSIS.clauses[0]],
        droppedClauses: 1,
        regeneration: 0,
        chunks: 1,
        aiJobId: 'j1',
      }),
      select: { id: true },
    });
  });

  it('should read a long contract in parts, count it once and merge the notes', async () => {
    const { service, executor, access } = setup({
      text: `${'a '.repeat(40_000)}\n\n`.repeat(3) + TEXT,
    });
    await expect(service.run(FIELDS, CONTEXT)).resolves.toEqual({
      analysisId: 'c1',
      droppedClauses: 1,
    });
    expect(access.assertQuota).toHaveBeenCalledTimes(1);
    const calls = executor.execute.mock.calls.map(
      ([options]) => options as { partial?: boolean; cacheKey?: string[] },
    );
    const parts = calls.length - 1;
    expect(parts).toBeGreaterThan(1);
    expect(calls.map((o) => o.partial)).toEqual([false, ...Array(parts).fill(true)]);
    expect(calls[0]?.cacheKey).toEqual([FIELDS.documentId, 'v2', 'EN', 'JORDAN', `0/${parts}`]);
    expect(calls[parts]?.cacheKey).toBeUndefined();
  });

  it('should key a forced re-analysis by its job and store it as a newer regeneration', async () => {
    const { service, executor, tx, db } = setup({
      text: `${'a '.repeat(40_000)}\n\n`.repeat(2),
    });
    await service.run({ ...FIELDS, force: true }, CONTEXT);
    expect(db.contractAnalysis.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { aiJobId: 'j1' },
    });
    expect((executor.execute.mock.calls[0]?.[0] as { cacheKey: string[] }).cacheKey).toContain(
      'job-j1',
    );
    expect(tx.contractAnalysis.create.mock.calls[0]?.[0]).toMatchObject({
      data: { regeneration: 2 },
    });
  });

  it('should reuse a stored analysis, end superseded on a newer version and refuse a missing or empty one', async () => {
    await expect(setup({ existing: { id: 'old' } }).service.run(FIELDS, CONTEXT)).resolves.toEqual({
      analysisId: 'old',
    });
    await expect(
      setup({
        document: { fileId: 'f1', currentVersion: 3, file: { jurisdiction: 'PALESTINE' } },
      }).service.run(FIELDS, CONTEXT),
    ).resolves.toEqual({ superseded: 1 });
    await expect(setup({ document: null }).service.run(FIELDS, CONTEXT)).rejects.toMatchObject({
      code: 'RES-001',
    });
    await expect(setup({ text: '  ' }).service.run(FIELDS, CONTEXT)).rejects.toMatchObject({
      code: 'BIZ-020',
    });
    await expect(setup({ text: null }).service.run(FIELDS, CONTEXT)).rejects.toMatchObject({
      code: 'BIZ-020',
    });
  });

  it('should keep the analysis a racing job stored first, and rethrow other errors', async () => {
    const raced = setup({ create: jest.fn().mockRejectedValue(P2002) });
    raced.db.contractAnalysis.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'first' });
    await expect(raced.service.run(FIELDS, CONTEXT)).resolves.toMatchObject({
      analysisId: 'first',
    });
    const lost = setup({ create: jest.fn().mockRejectedValue(P2002) });
    await expect(lost.service.run(FIELDS, CONTEXT)).rejects.toBe(P2002);
    const broken = setup({ create: jest.fn().mockRejectedValue(new Error('db down')) });
    await expect(broken.service.run(FIELDS, CONTEXT)).rejects.toThrow('db down');
  });

  it('should refuse to store outside an office context', async () => {
    const { tx } = setup();
    const service = new ContractAnalyzer(
      setup().executor as unknown as AiExecutor,
      { assertQuota: jest.fn() } as unknown as AiAccess,
      { db: setup().db } as unknown as PrismaService,
      { run: (work: (t: unknown) => unknown) => work(tx) } as unknown as UnitOfWork,
      new AiJobRegistry(),
      { get: () => undefined } as unknown as ClsService<RequestContext>,
    );
    await expect(service.run(FIELDS, CONTEXT)).rejects.toThrow('No office');
  });
});
