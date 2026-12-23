import type { ClsService } from 'nestjs-cls';

import { CaseAnswerer } from './case-answerer';
import type { RequestContext } from '../../common/context/request-context';
import type { FieldCipher } from '../../common/crypto/field-cipher';
import type { PrismaService } from '../../database/prisma.service';
import type { AiCache } from '../ai/ai-cache';
import type { AiExecutor, ExecuteOptions } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';

jest.mock('../ai-research/legal-research', () => ({
  officeRedactionContext: jest.fn().mockResolvedValue({ names: ['Omar Known'] }),
}));
jest.mock('../ai-summaries/redaction-context', () => ({
  fileRedactionContext: jest.fn().mockResolvedValue({ names: ['Layla Haddad'] }),
}));

const FILE = '01920000-0000-7000-8000-000000000001';
const DOC = '01920000-0000-7000-8000-000000000002';
const TEXT = 'Header. The monthly rent is 3,000 shekels. Footer';
const CONTEXT = { aiJobId: 'j1', userId: 'u1', signal: new AbortController().signal };
const FIELDS = {
  fileId: FILE,
  language: 'EN',
  questionEncrypted: 'sealed:How much is the rent?',
  documentIds: [DOC],
};
const ROW = { documentId: DOC, versionNumber: 2, chunkIndex: 0, start: 8, end: 42, name: 'Lease' };

function setup({
  file = { id: FILE } as object | null,
  rows = [ROW] as object[],
  texts = [{ documentId: DOC, text: TEXT }] as object[],
  vectors = [[0.1, 0.2]] as number[][],
  model = 'fake-embedding' as string | null,
  officeId = 'o1' as string | null,
} = {}) {
  const db = {
    legalFile: { findFirst: jest.fn().mockResolvedValue(file) },
    documentText: { findMany: jest.fn().mockResolvedValue(texts) },
    $queryRaw: jest.fn().mockResolvedValue(rows),
  };
  const executor = {
    embeddingModel: model,
    embed: jest.fn().mockResolvedValue({ vectors, model }),
    execute: jest.fn((_options: ExecuteOptions<unknown>) =>
      Promise.resolve({
        value: {
          found: true,
          answer: '3,000 shekels [P1].',
          citations: [{ passage: 'P1', quote: 'monthly rent is 3,000 shekels' }],
        },
        provider: 'fake',
        model: 'fake-1',
        promptVersion: 'case-qa.v1',
      }),
    ),
  };
  const cache = { set: jest.fn() };
  const registry = new AiJobRegistry();
  const answerer = new CaseAnswerer(
    executor as unknown as AiExecutor,
    registry,
    cache as unknown as AiCache,
    { db } as unknown as PrismaService,
    { decrypt: (value: string) => value.replace('sealed:', '') } as unknown as FieldCipher,
    { get: () => officeId } as unknown as ClsService<RequestContext>,
  );
  answerer.onModuleInit();
  return { run: registry.get('case-question'), db, executor, cache };
}

describe('CaseAnswerer (D-290)', () => {
  it('should answer from the retrieved chunks and keep the checked answer for its asker', async () => {
    const { run, executor, cache } = setup();
    await expect(run?.(FIELDS, CONTEXT)).resolves.toEqual({ citations: 1, dropped: 0 });
    const people = { names: ['Layla Haddad', 'Omar Known'], organisations: [] };
    expect(executor.embed).toHaveBeenCalledWith(
      expect.objectContaining({ texts: ['How much is the rent?'], redactionContext: people }),
    );
    const asked = executor.execute.mock.calls[0]?.[0];
    expect(asked).toMatchObject({ feature: 'CASE_QA', userId: 'u1', redactionContext: people });
    // Counted once against the quota, and never served from another caller's cache.
    expect(asked).not.toHaveProperty('partial');
    expect(asked).not.toHaveProperty('cacheKey');
    expect(asked?.prompt.user).toContain('"text":"The monthly rent is 3,000 shekels."');
    expect(asked?.prompt.user).not.toContain('Header');
    expect(cache.set).toHaveBeenCalledWith(
      'o1',
      ['case-qa', 'job', 'j1'],
      {
        fileId: FILE,
        documentIds: [DOC],
        answer: expect.objectContaining({
          status: 'VERIFIED',
          answer: '3,000 shekels [1].',
          documentsSearched: 1,
          citations: [expect.objectContaining({ start: 12, end: 41 })],
        }),
      },
      86_400,
    );
  });

  it('should answer in the language asked for', async () => {
    const { run, executor } = setup();
    await run?.({ ...FIELDS, language: 'AR' }, CONTEXT);
    expect(executor.execute.mock.calls[0]?.[0].prompt.system).toContain('Modern Standard Arabic');
  });

  it('should not call the model when nothing is indexed any more', async () => {
    for (const options of [{ rows: [] }, { model: null }]) {
      const { run, executor } = setup(options);
      await expect(run?.(FIELDS, CONTEXT)).rejects.toMatchObject({ code: 'BIZ-034' });
      expect(executor.execute).not.toHaveBeenCalled();
    }
  });

  it('should support nothing with a text gone meanwhile', async () => {
    const { run, cache } = setup({ texts: [] });
    await run?.(FIELDS, CONTEXT);
    expect(cache.set.mock.calls[0]?.[2].answer).toMatchObject({ status: 'NOT_FOUND' });
  });

  it('should fail for a deleted file, a missing vector or a job without an office', async () => {
    await expect(setup({ file: null }).run?.(FIELDS, CONTEXT)).rejects.toMatchObject({
      code: 'RES-001',
    });
    await expect(setup({ vectors: [] }).run?.(FIELDS, CONTEXT)).rejects.toMatchObject({
      code: 'AI-001',
    });
    await expect(setup({ officeId: null }).run?.(FIELDS, CONTEXT)).rejects.toThrow('No office');
  });
});
