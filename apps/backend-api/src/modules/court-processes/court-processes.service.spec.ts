import { CourtProcessesService, processChange } from './court-processes.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';

const ID = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const AT = new Date('2026-12-01T10:00:00Z');
const STEP = {
  id: ID(9),
  nameAr: 'تسجيل',
  nameEn: 'File',
  description: null,
  typicalDurationDays: 0,
};
const row = (officeId: string | null, over: Record<string, unknown> = {}) => ({
  id: ID(1),
  officeId,
  jurisdiction: 'PALESTINE',
  courtType: 'FIRST_INSTANCE',
  fileType: null,
  nameAr: 'دعوى',
  nameEn: 'Claim',
  steps: [STEP],
  isActive: true,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

function setup(found: ReturnType<typeof row> | null = row(null)) {
  const db = {
    office: { findFirstOrThrow: jest.fn().mockResolvedValue({ jurisdiction: 'PALESTINE' }) },
    legalFileType: { count: jest.fn().mockResolvedValue(1) },
    localCourtProcess: {
      findMany: jest.fn().mockResolvedValue([row(null), row(ID(5), { id: ID(2) })]),
      findFirst: jest.fn().mockResolvedValue(found),
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve(row(ID(5), { id: ID(3), ...args.data })),
      ),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const audit = { log: jest.fn() };
  const uow = { run: jest.fn((work: (tx: typeof db) => unknown) => work(db)) };
  const service = new CourtProcessesService(
    { db } as unknown as PrismaService,
    uow as unknown as UnitOfWork,
    audit as unknown as AuditService,
  );
  return { service, db, audit };
}

describe('CourtProcessesService (D-273)', () => {
  it("should list the office country's active platform rows and its own copies, filtered", async () => {
    const { service, db } = setup();
    const list = await service.list({ courtType: 'APPEAL', fileType: 'LITIGATION' });
    expect(list.map((p) => p.isPlatform)).toEqual([true, false]);
    expect(db.localCourtProcess.findMany.mock.calls[0]?.[0].where).toEqual({
      jurisdiction: 'PALESTINE',
      courtType: 'APPEAL',
      AND: [
        { OR: [{ officeId: null, isActive: true }, { officeId: { not: null } }] },
        { OR: [{ fileType: null }, { fileType: 'LITIGATION' }] },
      ],
    });
    await service.list({});
    expect(db.localCourtProcess.findMany.mock.calls[1]?.[0].where.AND).toHaveLength(1);
  });

  it('should read one visible process, else 404', async () => {
    await expect(setup().service.get(ID(1))).resolves.toMatchObject({ steps: [STEP] });
    await expect(setup(null).service.get(ID(1))).rejects.toMatchObject({ code: 'RES-001' });
    const retired = setup(row(null, { isActive: false })).service;
    await expect(retired.copy(ID(1))).rejects.toMatchObject({ code: 'RES-001' });
    await expect(setup(row(ID(5), { isActive: false })).service.get(ID(1))).resolves.toMatchObject({
      isActive: false,
    });
  });

  it("should copy a process of the office's country with fresh step ids, audited", async () => {
    const { service, db, audit } = setup();
    const copy = await service.copy(ID(1));
    expect(copy).toMatchObject({ id: ID(3), isPlatform: false, nameEn: 'Claim' });
    expect(copy.steps[0]?.id).not.toBe(STEP.id);
    expect(db.localCourtProcess.create.mock.calls[0]?.[0].data).not.toHaveProperty('officeId');
    expect(audit.log).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: 'CREATE',
        newValues: expect.objectContaining({ copiedFromId: ID(1), steps: 1 }),
      }),
    );
  });

  it("should not copy another country's process", async () => {
    const { service } = setup(row(null, { jurisdiction: 'JORDAN' }));
    await expect(service.copy(ID(1))).rejects.toMatchObject({ code: 'RES-001' });
  });

  it('should refuse to change or delete a platform row (403)', async () => {
    const { service, db } = setup(row(null));
    await expect(service.update(ID(1), { nameEn: 'X' })).rejects.toMatchObject({
      code: 'AUTH-100',
    });
    await expect(service.remove(ID(1))).rejects.toMatchObject({ code: 'AUTH-100' });
    expect(db.localCourtProcess.updateMany).not.toHaveBeenCalled();
    expect(db.localCourtProcess.deleteMany).not.toHaveBeenCalled();
  });

  it("should edit the office's own copy, checking its file type, audited", async () => {
    const { service, db, audit } = setup(row(ID(5)));
    await service.update(ID(1), { nameEn: 'Renamed', fileType: 'LITIGATION' });
    expect(db.legalFileType.count).toHaveBeenCalled();
    expect(db.localCourtProcess.updateMany).toHaveBeenCalledWith({
      where: { id: ID(1) },
      data: { nameEn: 'Renamed', fileType: 'LITIGATION' },
    });
    expect(audit.log).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ action: 'UPDATE', oldValues: { nameEn: 'Claim', fileType: null } }),
    );
  });

  it('should write nothing when nothing changes', async () => {
    const { service, db, audit } = setup(row(ID(5)));
    await service.update(ID(1), { nameEn: 'Claim', steps: [STEP] });
    expect(db.localCourtProcess.updateMany).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("should delete the office's own copy, audited", async () => {
    const { service, db, audit } = setup(row(ID(5)));
    await service.remove(ID(1));
    expect(db.localCourtProcess.deleteMany).toHaveBeenCalledWith({ where: { id: ID(1) } });
    expect(audit.log).toHaveBeenCalledWith(db, expect.objectContaining({ action: 'DELETE' }));
  });
});

describe('processChange', () => {
  it('should replace the steps and audit them by count', () => {
    const before = row(null) as never;
    const { data, old, next } = processChange(before, {
      steps: [STEP, { nameAr: 'ب', nameEn: 'B', typicalDurationDays: 3 }],
    });
    expect((data.steps as unknown[]).length).toBe(2);
    expect(old).toEqual({ steps: 1 });
    expect(next).toEqual({ steps: 2 });
  });
});
