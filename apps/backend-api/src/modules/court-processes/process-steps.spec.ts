import {
  addDays,
  currentIndex,
  lastCompletedIndex,
  libraryStepsOf,
  overdueStep,
  schedule,
  snapshot,
  trackedSteps,
  trackerStepsOf,
  withIds,
} from './process-steps';
import type { StoredStep } from './process-steps';

const ID = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const step = (n: number, days: number, completedOn: string | null = null): StoredStep => ({
  id: ID(n),
  nameAr: `مرحلة ${n}`,
  nameEn: `Step ${n}`,
  description: null,
  typicalDurationDays: days,
  completedOn,
  completedById: completedOn ? ID(99) : null,
  note: null,
});

describe('process steps (D-273)', () => {
  it('should add calendar days across months and years', () => {
    expect(addDays('2026-12-25', 10)).toBe('2027-01-04');
    expect(addDays('2026-03-01', 0)).toBe('2026-03-01');
  });

  it('should keep sent step ids, give new steps one, and default the description', () => {
    const steps = withIds([
      { id: ID(1), nameAr: 'أ', nameEn: 'A', typicalDurationDays: 1 },
      { nameAr: 'ب', nameEn: 'B', description: 'why', typicalDurationDays: 2 },
    ]);
    expect(steps[0]).toEqual({
      id: ID(1),
      nameAr: 'أ',
      nameEn: 'A',
      description: null,
      typicalDurationDays: 1,
    });
    expect(steps[1]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(steps[1]?.description).toBe('why');
    expect(snapshot(steps)[1]).toMatchObject({
      completedOn: null,
      completedById: null,
      note: null,
    });
  });

  it('should refuse stored steps that do not match their schema', () => {
    expect(() => libraryStepsOf([{ id: 'x' }])).toThrow();
    expect(() => trackerStepsOf({})).toThrow();
    expect(trackerStepsOf([step(1, 3)])).toHaveLength(1);
  });

  it('should find the current and the last completed step', () => {
    const steps = [step(1, 0, '2026-01-01'), step(2, 5, '2026-01-04'), step(3, 7), step(4, 2)];
    expect(currentIndex(steps)).toBe(2);
    expect(lastCompletedIndex(steps)).toBe(1);
    expect(lastCompletedIndex([step(1, 0)])).toBe(-1);
    const done = [step(1, 0, '2026-01-01')];
    expect(currentIndex(done)).toBe(-1);
    expect(lastCompletedIndex(done)).toBe(0);
  });

  it('should chain expected dates from the last completion, then from each expected date', () => {
    const steps = [step(1, 0, '2026-01-01'), step(2, 5, '2026-01-10'), step(3, 7), step(4, 2)];
    expect(schedule(steps, '2025-12-31')).toEqual({
      expected: [null, null, '2026-01-17', '2026-01-19'],
      nextDueOn: '2026-01-17',
    });
    // Nothing completed: from the start.
    expect(schedule([step(1, 3), step(2, 1)], '2026-02-01').nextDueOn).toBe('2026-02-04');
    expect(schedule([step(1, 3, '2026-02-02')], '2026-02-01').nextDueOn).toBeNull();
  });

  it("should name an overdue tracker's current step, and nothing for a finished or undated one", () => {
    const file = { id: ID(50), fileNumber: 'F-1', title: 'Rent' };
    const due = new Date('2026-01-05T00:00:00Z');
    expect(
      overdueStep({ steps: [step(1, 0, '2026-01-01'), step(2, 4)], nextDueOn: due, file }),
    ).toEqual([
      { file, stepId: ID(2), nameAr: 'مرحلة 2', nameEn: 'Step 2', expectedOn: '2026-01-05' },
    ]);
    expect(overdueStep({ steps: [step(1, 0, '2026-01-01')], nextDueOn: due, file })).toEqual([]);
    expect(overdueStep({ steps: [step(1, 0)], nextDueOn: null, file })).toEqual([]);
  });

  it('should show who completed each step and flag only the current step once overdue', () => {
    const steps = [step(1, 0, '2026-01-01'), step(2, 5), step(3, 1)];
    const names = new Map([[ID(99), 'Omar']]);
    const late = trackedSteps(steps, '2026-01-01', '2026-01-07', names);
    expect(late.map((s) => [s.isCurrent, s.isOverdue, s.expectedOn])).toEqual([
      [false, false, null],
      [true, true, '2026-01-06'],
      [false, false, '2026-01-07'],
    ]);
    expect(late[0]?.completedBy).toEqual({ id: ID(99), fullName: 'Omar' });
    expect(late[1]?.completedBy).toBeNull();
    expect(trackedSteps(steps, '2026-01-01', '2026-01-06', new Map())[1]?.isOverdue).toBe(false);
    // A colleague no longer visible still shows as someone.
    expect(trackedSteps(steps, '2026-01-01', '2026-01-06', new Map())[0]?.completedBy).toEqual({
      id: ID(99),
      fullName: '',
    });
  });
});
