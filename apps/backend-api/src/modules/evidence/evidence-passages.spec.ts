import type { ClsService } from 'nestjs-cls';

import { DOCUMENT_CHARS, EvidencePassages, passagesOf } from './evidence-passages';
import type { RequestContext } from '../../common/context/request-context';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { AiExecutor } from '../ai/ai-executor';

const SIGNAL = new AbortController().signal;
const long = { id: 'long', versionNumber: 1, text: 'abcdefghij'.repeat(2_000) };
const short = { id: 'short', versionNumber: 1, text: 'A short letter.' };

function setup({
  model = 'fake-embedding' as string | null,
  officeId = 'o1' as string | null,
} = {}) {
  const executor = {
    embeddingModel: model,
    embed: jest.fn().mockResolvedValue({ vectors: [[0.1], [0.2]], model }),
  };
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ documentId: 'long', start: 12_000, end: 15_000 }])
      .mockResolvedValueOnce([{ documentId: 'long', start: 3_000, end: 6_000 }]),
  };
  const passages = new EvidencePassages(
    executor as unknown as AiExecutor,
    { run: (work: (t: typeof tx) => unknown) => work(tx) } as unknown as UnitOfWork,
    { get: () => officeId } as unknown as ClsService<RequestContext>,
  );
  return { passages, executor, tx };
}

describe('EvidencePassages (D-281)', () => {
  it('should read short documents whole without embedding anything', async () => {
    const { passages, executor } = setup();
    const result = await passages.select([short], ['claim'], { names: [] }, SIGNAL);
    expect(result.get('short')).toEqual([short.text]);
    expect(executor.embed).not.toHaveBeenCalled();
  });

  it('should read the beginning of a long document when embeddings are off', async () => {
    const { passages, executor } = setup({ model: null });
    const result = await passages.select([long], ['claim'], { names: [] }, SIGNAL);
    expect(result.get('long')).toEqual([long.text.slice(0, DOCUMENT_CHARS)]);
    expect(executor.embed).not.toHaveBeenCalled();
  });

  it('should read the chunks nearest to each claim of a long document, in text order', async () => {
    const { passages, tx } = setup();
    const result = await passages.select([long, short], ['one', 'two'], { names: [] }, SIGNAL);
    expect(result.get('long')).toEqual([
      long.text.slice(3_000, 6_000),
      long.text.slice(12_000, 15_000),
    ]);
    expect(tx.$executeRaw.mock.calls[0]?.[0].join('')).toContain('hnsw.iterative_scan');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    // Only the long documents of the job are searched, in the office.
    expect(tx.$queryRaw.mock.calls[0]?.slice(1)).toEqual(expect.arrayContaining(['o1', ['long']]));
  });

  it('should refuse to search without an office', async () => {
    const { passages } = setup({ officeId: null });
    await expect(passages.select([long], ['one'], { names: [] }, SIGNAL)).rejects.toThrow(
      'No office',
    );
  });
});

describe('passagesOf', () => {
  const hit = (start: number, end: number, rank: number) => ({
    documentId: 'long',
    start,
    end,
    rank,
  });

  it('should merge overlapping chunks and read a chunk near two claims once', () => {
    const hits = [hit(1_000, 4_000, 0), hit(3_600, 6_000, 1), hit(1_000, 4_000, 0)];
    expect(passagesOf(long, hits)).toEqual([long.text.slice(1_000, 6_000)]);
  });

  it('should spend the budget on the nearest chunks first', () => {
    const hits = [hit(0, 3_000, 2), hit(15_000, 19_000, 0), hit(9_000, 13_000, 1)];
    expect(passagesOf(long, hits)).toEqual([
      long.text.slice(9_000, 13_000),
      long.text.slice(15_000, 19_000),
    ]);
  });

  it('should never read more than the budget', () => {
    const hits = [hit(0, 7_000, 0), hit(10_000, 14_000, 1)];
    expect(passagesOf(long, hits).join('')).toHaveLength(DOCUMENT_CHARS);
    expect(passagesOf(long, [hit(0, 9_000, 0), hit(10_000, 14_000, 1)])).toEqual([
      long.text.slice(0, DOCUMENT_CHARS),
    ]);
  });
});
