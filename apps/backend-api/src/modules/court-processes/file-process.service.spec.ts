import type { ClsService } from 'nestjs-cls';

import { FileProcessService } from './file-process.service';
import type { StoredStep } from './process-steps';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { CaseAccessService } from '../legal-files/case-access.service';
import type { TimelineService } from '../timeline/timeline.service';

const ID = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const FILE = ID(1);
const ME = ID(7);
// 10:00 in Hebron on 2026-03-10.
const NOW = new Date('2026-03-10T08:00:00Z');
const AT = new Date('2026-03-01T10:00:00Z');
const libraryStep = (n: number, days: number) => ({
  id: ID(n),
  nameAr: `مرحلة ${n}`,
  nameEn: `Step ${n}`,
  description: null,
  typicalDurationDays: days,
});
const stored = (n: number, days: number, completedOn: string | null = null): StoredStep => ({
  ...libraryStep(n, days),
  completedOn,
  completedById: completedOn ? ME : null,
  note: null,
});
const PROCESS = {
  id: ID(50),
  officeId: null,
  jurisdiction: 'PALESTINE',
  courtType: 'FIRST_INSTANCE',
  fileType: null,
  nameAr: 'دعوى',
  nameEn: 'Claim',
  steps: [libraryStep(11, 0), libraryStep(12, 14)],
  isActive: true,
  createdAt: AT,
  updatedAt: AT,
};
const tracker = (steps: StoredStep[]) => ({
  id: ID(60),
  officeId: ID(2),
  fileId: FILE,
  processId: PROCESS.id,
  courtType: 'FIRST_INSTANCE',
  nameAr: 'دعوى',
  nameEn: 'Claim',
  steps,
  startedOn: new Date('2026-03-01T00:00:00Z'),
  nextDueOn: null,
  createdAt: AT,
  updatedAt: AT,
});

/** The data of the first tracker update. */
const written = (db: { fileProcessTracker: { update: jest.Mock } }) =>
  db.fileProcessTracker.update.mock.calls[0]?.[0].data as {
    steps: StoredStep[];
    nextDueOn: Date | null;
  };

function setup(current: ReturnType<typeof tracker> | null = null, court = true) {
  const db = {
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'OPEN', deleted: false }]),
    office: { findFirstOrThrow: jest.fn().mockResolvedValue({ timezone: 'Asia/Hebron' }) },
    user: { findMany: jest.fn().mockResolvedValue([{ id: ME, fullName: 'Omar' }]) },
    legalFile: {
      findFirstOrThrow: jest.fn().mockResolvedValue({
        jurisdiction: 'PALESTINE',
        fileType: 'LITIGATION',
        court: court ? { courtType: 'FIRST_INSTANCE' } : null,
      }),
    },
    localCourtProcess: {
      findMany: jest.fn().mockResolvedValue([PROCESS]),
      findFirst: jest.fn().mockResolvedValue(PROCESS),
    },
    fileProcessTracker: {
      findFirst: jest.fn().mockResolvedValue(current),
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...tracker([]), ...args.data }),
      ),
      update: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...(current ?? tracker([])), ...args.data }),
      ),
    },
  };
  const context: Partial<RequestContext> = { officeId: ID(2) as never, userId: ME as never };
  const access = { assertFileAccess: jest.fn().mockResolvedValue({ id: FILE }) };
  const audit = { log: jest.fn() };
  const timeline = { record: jest.fn() };
  const service = new FileProcessService(
    { get: (key: keyof RequestContext) => context[key] } as unknown as ClsService<RequestContext>,
    { db } as unknown as PrismaService,
    { run: (work: (tx: typeof db) => unknown) => work(db) } as unknown as UnitOfWork,
    access as unknown as CaseAccessService,
    audit as unknown as AuditService,
    timeline as unknown as TimelineService,
  );
  return { service, db, access, audit, timeline, context };
}

describe('FileProcessService (D-273)', () => {
  it("should suggest the processes of the file's country and court type, own copies first", async () => {
    const { service, db, access } = setup();
    const result = await service.get(FILE, NOW);
    expect(access.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(result).toEqual({
      tracker: null,
      suggestions: [expect.objectContaining({ id: PROCESS.id })],
    });
    const args = db.localCourtProcess.findMany.mock.calls[0]?.[0];
    expect(args.where).toEqual({
      jurisdiction: 'PALESTINE',
      isActive: true,
      courtType: 'FIRST_INSTANCE',
      OR: [{ fileType: null }, { fileType: 'LITIGATION' }],
    });
    expect(args.orderBy[0]).toEqual({ officeId: { sort: 'asc', nulls: 'last' } });
  });

  it('should suggest every court type for a file without a court, and show the tracker', async () => {
    const { service, db } = setup(tracker([stored(11, 0, '2026-03-01'), stored(12, 5)]), false);
    const { tracker: shown } = await service.get(FILE, NOW);
    expect(db.localCourtProcess.findMany.mock.calls[0]?.[0].where).not.toHaveProperty('courtType');
    expect(shown).toMatchObject({ startedOn: '2026-03-01', currentStepId: ID(12) });
    expect(shown?.steps[0]?.completedBy).toEqual({ id: ME, fullName: 'Omar' });
    // Due on 03-06, today is 03-10.
    expect(shown?.steps[1]).toMatchObject({ expectedOn: '2026-03-06', isOverdue: true });
  });

  it('should show a finished tracker with no current step and nobody to name', async () => {
    const { service, db } = setup(tracker([stored(11, 0, '2026-03-01')]));
    db.user.findMany.mockResolvedValueOnce([]);
    const { tracker: shown } = await service.get(FILE, NOW);
    expect(shown?.currentStepId).toBeNull();
    expect(shown?.steps[0]).toMatchObject({
      isCurrent: false,
      isOverdue: false,
      expectedOn: null,
      completedBy: { id: ME, fullName: '' },
    });
  });

  it('should date everything by the clock when no time is given', async () => {
    const steps = () => [stored(11, 0, '2026-03-05'), stored(12, 3)];
    await expect(setup(tracker(steps())).service.get(FILE)).resolves.toHaveProperty('tracker');
    await expect(setup().service.start(FILE, { processId: PROCESS.id })).resolves.toHaveProperty(
      'startedOn',
    );
    await expect(
      setup(tracker(steps())).service.complete(FILE, ID(12), {}),
    ).resolves.toHaveProperty('currentStepId', null);
    await expect(setup(tracker(steps())).service.undo(FILE, ID(11))).resolves.toHaveProperty(
      'currentStepId',
      ID(11),
    );
  });

  it('should complete the last step without a note, clearing the next due date', async () => {
    const { service, db, audit } = setup(tracker([stored(11, 0, '2026-03-02'), stored(12, 3)]));
    const after = await service.complete(FILE, ID(12), {}, NOW);
    expect(written(db)).toMatchObject({ nextDueOn: null });
    expect(written(db).steps[1]).toMatchObject({ completedOn: '2026-03-10', note: null });
    expect(after.currentStepId).toBeNull();
    expect(audit.log).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ newValues: expect.objectContaining({ hasNote: false }) }),
    );
  });

  it('should start a process as a snapshot dated today, audited', async () => {
    const { service, db, access, audit } = setup();
    const started = await service.start(FILE, { processId: PROCESS.id }, NOW);
    expect(access.assertFileAccess).toHaveBeenCalledWith(FILE, 'write');
    expect(db.$queryRaw).toHaveBeenCalled();
    const data = db.fileProcessTracker.create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({
      fileId: FILE,
      officeId: ID(2),
      processId: PROCESS.id,
      startedOn: new Date('2026-03-10T00:00:00Z'),
      nextDueOn: new Date('2026-03-10T00:00:00Z'),
    });
    expect(started.currentStepId).toBe(ID(11));
    expect(audit.log).toHaveBeenCalledWith(db, expect.objectContaining({ action: 'CREATE' }));
  });

  it('should replace a tracker with nothing completed, and refuse one under way (BIZ-031)', async () => {
    const fresh = setup(tracker([stored(11, 0), stored(12, 14)]));
    await fresh.service.start(FILE, { processId: PROCESS.id }, NOW);
    expect(fresh.db.fileProcessTracker.update).toHaveBeenCalled();
    expect(fresh.audit.log).toHaveBeenCalledWith(
      fresh.db,
      expect.objectContaining({ action: 'UPDATE' }),
    );
    const busy = setup(tracker([stored(11, 0, '2026-03-02'), stored(12, 14)]));
    await expect(busy.service.start(FILE, { processId: PROCESS.id }, NOW)).rejects.toMatchObject({
      code: 'BIZ-031',
    });
  });

  it('should start on a past date for a file under way, never on a future one', async () => {
    const { service, db } = setup();
    const started = await service.start(
      FILE,
      { processId: PROCESS.id, startedOn: '2025-06-01' },
      NOW,
    );
    expect(started.startedOn).toBe('2025-06-01');
    expect(started.steps[0]).toMatchObject({ isOverdue: true, expectedOn: '2025-06-01' });
    expect(db.fileProcessTracker.create.mock.calls[0]?.[0].data.startedOn).toEqual(
      new Date('2025-06-01T00:00:00Z'),
    );
    await expect(
      setup().service.start(FILE, { processId: PROCESS.id, startedOn: '2026-03-11' }, NOW),
    ).rejects.toMatchObject({
      details: [{ field: 'startedOn', message: 'validation.futureDate' }],
    });
  });

  it('should refuse a process the office cannot use (400)', async () => {
    const { service, db } = setup();
    db.localCourtProcess.findFirst.mockResolvedValueOnce(null);
    await expect(service.start(FILE, { processId: ID(99) }, NOW)).rejects.toMatchObject({
      code: 'VAL-001',
    });
  });

  it('should complete the current step today, with a timeline event and an audit row', async () => {
    const { service, db, timeline, audit } = setup(tracker([stored(11, 0), stored(12, 14)]));
    const after = await service.complete(FILE, ID(11), { note: 'Filed at the registry' }, NOW);
    const data = written(db);
    expect(data.steps[0]).toMatchObject({
      completedOn: '2026-03-10',
      completedById: ME,
      note: 'Filed at the registry',
    });
    expect(data.nextDueOn).toEqual(new Date('2026-03-24T00:00:00Z'));
    expect(after.currentStepId).toBe(ID(12));
    expect(timeline.record).toHaveBeenCalledWith(db, {
      fileId: FILE,
      eventType: 'PROCESS_STEP_COMPLETED',
      sourceType: 'FileProcessTracker',
      sourceId: ID(60),
      payload: { stepId: ID(11), stepAr: 'مرحلة 11', stepEn: 'Step 11', completedOn: '2026-03-10' },
    });
    expect(audit.log).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        newValues: { stepId: ID(11), completedOn: '2026-03-10', hasNote: true },
      }),
    );
  });

  it('should take a past completion date, but not a future one or one before the previous', async () => {
    const steps = () => [stored(11, 0, '2026-03-05'), stored(12, 14)];
    const ok = setup(tracker(steps()));
    await ok.service.complete(FILE, ID(12), { completedOn: '2026-03-08' }, NOW);
    expect(written(ok.db).nextDueOn).toBeNull();
    await expect(
      setup(tracker(steps())).service.complete(FILE, ID(12), { completedOn: '2026-03-11' }, NOW),
    ).rejects.toMatchObject({
      code: 'VAL-001',
      details: [{ field: 'completedOn', message: 'validation.futureDate' }],
    });
    await expect(
      setup(tracker(steps())).service.complete(FILE, ID(12), { completedOn: '2026-03-04' }, NOW),
    ).rejects.toMatchObject({
      details: [{ field: 'completedOn', message: 'validation.stepBeforePrevious' }],
    });
  });

  it('should complete and undo only in order (BIZ-030)', async () => {
    const steps = () => [stored(11, 0, '2026-03-05'), stored(12, 14), stored(13, 3)];
    await expect(
      setup(tracker(steps())).service.complete(FILE, ID(13), {}, NOW),
    ).rejects.toMatchObject({ code: 'BIZ-030' });
    await expect(setup(tracker(steps())).service.undo(FILE, ID(12), NOW)).rejects.toMatchObject({
      code: 'BIZ-030',
    });
  });

  it('should undo the last completed step, with a timeline event', async () => {
    const { service, db, timeline } = setup(tracker([stored(11, 0, '2026-03-05'), stored(12, 14)]));
    const after = await service.undo(FILE, ID(11), NOW);
    expect(written(db).steps[0]).toMatchObject({
      completedOn: null,
      completedById: null,
    });
    expect(after.currentStepId).toBe(ID(11));
    expect(timeline.record).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ eventType: 'PROCESS_STEP_UNDONE' }),
    );
  });

  it('should answer 404 without a tracker or for an unknown step', async () => {
    await expect(setup(null).service.complete(FILE, ID(11), {}, NOW)).rejects.toMatchObject({
      code: 'RES-001',
    });
    await expect(
      setup(tracker([stored(11, 0)])).service.undo(FILE, ID(99), NOW),
    ).rejects.toMatchObject({ code: 'RES-001' });
  });

  it('should fail loudly without a caller in the context', async () => {
    const { service, context } = setup(tracker([stored(11, 0)]));
    context.userId = undefined;
    await expect(service.complete(FILE, ID(11), {}, NOW)).rejects.toThrow('No caller');
    context.officeId = undefined;
    await expect(service.start(FILE, { processId: PROCESS.id }, NOW)).rejects.toThrow('No office');
  });
});
