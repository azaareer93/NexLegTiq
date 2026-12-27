import { PlatformCourtProcessesService } from './platform-court-processes.service';
import type { PrismaService } from '../../database/prisma.service';
import type { PlatformAuditService } from '../platform-auth/platform-audit.service';

const ID = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const ADMIN = ID(100);
const CLIENT = { ip: '127.0.0.1', userAgent: 'jest', requestId: 'req-12345678' };
const AT = new Date('2026-12-01T10:00:00Z');
const STEP = { id: ID(9), nameAr: 'أ', nameEn: 'A', description: null, typicalDurationDays: 2 };
const ROW = {
  id: ID(1),
  officeId: null,
  jurisdiction: 'PALESTINE',
  courtType: 'APPEAL',
  fileType: null,
  nameAr: 'استئناف',
  nameEn: 'Appeal',
  steps: [STEP],
  isActive: true,
  createdAt: AT,
  updatedAt: AT,
};

function setup({ found = ROW as typeof ROW | null, typeCount = 1 } = {}) {
  const tx = {
    legalFileType: { count: jest.fn().mockResolvedValue(typeCount) },
    localCourtProcess: {
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...ROW, ...args.data }),
      ),
      findFirst: jest.fn().mockResolvedValue(found),
      update: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...ROW, ...args.data }),
      ),
    },
  };
  const unscoped = {
    localCourtProcess: { findMany: jest.fn().mockResolvedValue([ROW]) },
    $transaction: jest.fn((work: (t: typeof tx) => unknown) => work(tx)),
  };
  const audit = { log: jest.fn() };
  const service = new PlatformCourtProcessesService(
    { unscoped: () => unscoped } as unknown as PrismaService,
    audit as unknown as PlatformAuditService,
  );
  return { service, tx, unscoped, audit };
}

describe('PlatformCourtProcessesService (D-273)', () => {
  it("should list a country's platform processes, filtered", async () => {
    const { service, unscoped } = setup();
    await expect(
      service.list({ jurisdiction: 'PALESTINE', courtType: 'APPEAL', fileType: 'LITIGATION' }),
    ).resolves.toEqual([expect.objectContaining({ isPlatform: true, nameEn: 'Appeal' })]);
    expect(unscoped.localCourtProcess.findMany.mock.calls[0]?.[0].where).toEqual({
      officeId: null,
      jurisdiction: 'PALESTINE',
      courtType: 'APPEAL',
      OR: [{ fileType: null }, { fileType: 'LITIGATION' }],
    });
    await service.list({ jurisdiction: 'JORDAN' });
    expect(unscoped.localCourtProcess.findMany.mock.calls[1]?.[0].where).toEqual({
      officeId: null,
      jurisdiction: 'JORDAN',
    });
  });

  it('should create a platform process with step ids, audited', async () => {
    const { service, tx, audit } = setup();
    const created = await service.create(
      {
        jurisdiction: 'PALESTINE',
        courtType: 'APPEAL',
        nameAr: 'استئناف',
        nameEn: 'Appeal',
        steps: [{ nameAr: 'أ', nameEn: 'A', typicalDurationDays: 2 }],
      },
      ADMIN,
      CLIENT,
    );
    expect(created.steps[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(tx.localCourtProcess.create.mock.calls[0]?.[0].data).toMatchObject({
      fileType: null,
      isActive: true,
    });
    expect(tx.legalFileType.count).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ adminId: ADMIN, action: 'COURT_PROCESS_CREATED' }),
      CLIENT,
      tx,
    );
  });

  it('should refuse a file type the country does not have (400 VAL-001)', async () => {
    const { service, tx } = setup({ typeCount: 0 });
    await expect(
      service.create(
        {
          jurisdiction: 'PALESTINE',
          courtType: 'APPEAL',
          fileType: 'NOPE',
          nameAr: 'أ',
          nameEn: 'A',
          steps: [STEP],
        },
        ADMIN,
        CLIENT,
      ),
    ).rejects.toMatchObject({ code: 'VAL-001' });
    expect(tx.localCourtProcess.create).not.toHaveBeenCalled();
  });

  it('should edit a platform process, audited, and write nothing for no change', async () => {
    const { service, tx, audit } = setup();
    await expect(service.update(ID(1), { isActive: false }, ADMIN, CLIENT)).resolves.toMatchObject({
      isActive: false,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'COURT_PROCESS_UPDATED',
        oldValues: { isActive: true },
        newValues: { isActive: false },
      }),
      CLIENT,
      tx,
    );
    await service.update(ID(1), { nameEn: 'Appeal' }, ADMIN, CLIENT);
    expect(tx.localCourtProcess.update).toHaveBeenCalledTimes(1);
  });

  it('should answer 404 for an unknown or office process', async () => {
    const { service } = setup({ found: null });
    await expect(service.update(ID(1), { isActive: false }, ADMIN, CLIENT)).rejects.toMatchObject({
      code: 'RES-001',
    });
  });
});
