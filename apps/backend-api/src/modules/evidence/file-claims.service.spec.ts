import type { ClsService } from 'nestjs-cls';

import { FileClaimsService } from './file-claims.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { CaseAccessService } from '../legal-files/case-access.service';

const T = new Date('2026-12-20T08:00:00Z');
const claim = (o: object = {}) => ({
  id: 'c1',
  fileId: 'f1',
  kind: 'CLAIM',
  text: 'The rent was not paid',
  createdAt: T,
  updatedAt: T,
  ...o,
});

function setup({ officeId = 'o1', count = 0 } = {}) {
  const db = {
    fileClaim: {
      findMany: jest.fn().mockResolvedValue([claim()]),
      findFirst: jest.fn().mockResolvedValue({ ...claim(), _count: { suggestions: 2 } }),
      count: jest.fn().mockResolvedValue(count),
      create: jest.fn().mockResolvedValue(claim()),
      update: jest.fn(({ data }: { data: object }) => claim(data)),
      delete: jest.fn(),
    },
    evidenceSuggestion: { deleteMany: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'OPEN', deleted: false }]),
  };
  const access = { assertFileAccess: jest.fn() };
  const audit = { log: jest.fn() };
  const service = new FileClaimsService(
    { get: () => officeId } as unknown as ClsService<RequestContext>,
    { db } as unknown as PrismaService,
    { run: (work: (tx: typeof db) => unknown) => work(db) } as unknown as UnitOfWork,
    access as unknown as CaseAccessService,
    audit as unknown as AuditService,
  );
  return { service, db, access, audit };
}

describe('FileClaimsService (D-281)', () => {
  it('should read with a visible file and write with edit rights, keeping the text out of the audit', async () => {
    const { service, access, audit } = setup();
    await expect(service.list('f1')).resolves.toEqual([
      { ...claim(), createdAt: T.toISOString(), updatedAt: T.toISOString() },
    ]);
    expect(access.assertFileAccess).toHaveBeenLastCalledWith('f1', 'read');
    await service.create('f1', { kind: 'CLAIM', text: 'The rent was not paid' });
    expect(access.assertFileAccess).toHaveBeenLastCalledWith('f1', 'write');
    expect(audit.log.mock.calls[0]?.[1]).toEqual({
      entityType: 'FileClaim',
      entityId: 'c1',
      action: 'CREATE',
      newValues: { fileId: 'f1', kind: 'CLAIM' },
    });
  });

  it('should refuse the 31st claim and a write without an office', async () => {
    const full = setup({ count: 30 });
    await expect(full.service.create('f1', { kind: 'CLAIM', text: 'x' })).rejects.toMatchObject({
      code: 'VAL-001',
    });
    expect(full.db.fileClaim.create).not.toHaveBeenCalled();
    const { service } = setup({ officeId: '' });
    await expect(service.remove('f1', 'c1')).rejects.toThrow('No office caller');
  });

  it('should drop the suggestions nobody accepted when the text changes, not when the kind does', async () => {
    const { service, db, audit } = setup();
    await service.update('f1', 'c1', { kind: 'DEFENSE' });
    expect(db.evidenceSuggestion.deleteMany).not.toHaveBeenCalled();
    expect(audit.log.mock.calls[0]?.[1].newValues).toEqual({ kind: 'DEFENSE' });
    await service.update('f1', 'c1', { text: 'Another claim' });
    expect(db.evidenceSuggestion.deleteMany).toHaveBeenCalledWith({
      where: { claimId: 'c1', status: { not: 'ACCEPTED' } },
    });
    expect(audit.log.mock.calls[1]?.[1].newValues).toEqual({ kind: 'CLAIM', textChanged: true });
  });

  it('should refuse an empty change and write nothing for the same values', async () => {
    const { service, db } = setup();
    await expect(service.update('f1', 'c1', {})).rejects.toMatchObject({ code: 'VAL-001' });
    await service.update('f1', 'c1', { kind: 'CLAIM', text: 'The rent was not paid' });
    expect(db.fileClaim.update).not.toHaveBeenCalled();
  });

  it('should audit a deletion with its suggestions, and answer 404 for a claim of another file', async () => {
    const { service, db, audit } = setup();
    await service.remove('f1', 'c1');
    expect(audit.log.mock.calls[0]?.[1].oldValues).toEqual({
      fileId: 'f1',
      kind: 'CLAIM',
      suggestions: 2,
    });
    db.fileClaim.findFirst.mockResolvedValue(null);
    await expect(service.remove('f1', 'c9')).rejects.toMatchObject({ code: 'RES-001' });
    await expect(service.update('f1', 'c9', { kind: 'CLAIM' })).rejects.toMatchObject({
      code: 'RES-001',
    });
  });
});
