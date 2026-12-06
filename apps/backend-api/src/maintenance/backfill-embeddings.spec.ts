import { backfillEmbeddings } from './backfill-embeddings';
import type { TenantRunner } from '../common/tenancy/tenant-runner';
import type { AppConfig } from '../config/app-config';
import type { PrismaService } from '../database/prisma.service';

function deps(model: string | undefined) {
  const queue = { document: jest.fn(), file: jest.fn() };
  const queryRaw = jest
    .fn()
    .mockResolvedValueOnce([{ id: 'd1' }, { id: 'd2' }])
    .mockResolvedValueOnce([{ id: 'f1' }]);
  const prisma = {
    unscoped: () => ({ office: { findMany: jest.fn().mockResolvedValue([{ id: 'o1' }]) } }),
    db: { $queryRaw: queryRaw },
  } as unknown as PrismaService;
  const tenant = {
    run: jest.fn((_context: unknown, work: () => unknown) => work()),
  } as unknown as TenantRunner;
  const config = { ai: { embedding: model ? { model } : null } } as unknown as AppConfig;
  return { prisma, tenant, queue, config, logger: { info: jest.fn() } };
}

describe('backfillEmbeddings (D-271)', () => {
  it('should queue the missing documents and files of each office and count them', async () => {
    const d = deps('m1');
    await expect(backfillEmbeddings(d)).resolves.toEqual({ offices: 1, documents: 2, files: 1 });
    expect(d.queue.document.mock.calls).toEqual([['d1'], ['d2']]);
    expect(d.queue.file).toHaveBeenCalledWith('f1');
    expect(d.logger.info).toHaveBeenCalledWith(
      { officeId: 'o1', documents: 2, files: 1 },
      'Embeddings queued',
    );
  });

  it('should refuse to run while embeddings are off', async () => {
    await expect(backfillEmbeddings(deps(undefined))).rejects.toThrow('nothing to backfill');
  });
});
