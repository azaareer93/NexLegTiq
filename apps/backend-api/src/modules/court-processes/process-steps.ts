import { ProcessStepSchema } from '@nexlegtiq/shared-contracts';
import type {
  DashboardProcessStep,
  ProcessStep,
  ProcessStepInput,
  TrackedStep,
} from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

import { uuidV7 } from '../../common/ids/uuid-v7';
import type { Prisma } from '../../generated/prisma/client';

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` plus `days` (calendar arithmetic, no time zone involved). */
export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** A `@db.Date` value as `YYYY-MM-DD`, and back. */
export const fromDbDate = (value: Date): string => value.toISOString().slice(0, 10);
export const toDbDate = (date: string): Date => new Date(`${date}T00:00:00Z`);

/** A step of a file's tracker as stored (D-273): the library step plus its completion. */
export const StoredStepSchema = ProcessStepSchema.extend({
  completedOn: z.iso.date().nullable(),
  completedById: z.uuid().nullable(),
  note: z.string().nullable(),
});
export type StoredStep = z.infer<typeof StoredStepSchema>;

const LibrarySteps = z.array(ProcessStepSchema);
const TrackerSteps = z.array(StoredStepSchema);

/** Steps read back from the database: a row that fails its schema is a bug, so it throws (500), never half-renders. */
export const libraryStepsOf = (json: Prisma.JsonValue): ProcessStep[] => LibrarySteps.parse(json);
export const trackerStepsOf = (json: Prisma.JsonValue): StoredStep[] => TrackerSteps.parse(json);

/** Steps to store: a step without an id gets one; a sent id keeps the step's identity across edits. */
export const withIds = (steps: readonly ProcessStepInput[]): ProcessStep[] =>
  steps.map((step) => ({
    id: step.id ?? uuidV7(),
    nameAr: step.nameAr,
    nameEn: step.nameEn,
    description: step.description ?? null,
    typicalDurationDays: step.typicalDurationDays,
  }));

/** A process's steps as a new tracker's: nothing completed yet. */
export const snapshot = (steps: readonly ProcessStep[]): StoredStep[] =>
  steps.map((step) => ({ ...step, completedOn: null, completedById: null, note: null }));

/** Index of the current step (the first not completed), -1 once every step is done. */
export const currentIndex = (steps: readonly StoredStep[]): number =>
  steps.findIndex((step) => step.completedOn === null);

/** Index of the last completed step, -1 before any. */
export const lastCompletedIndex = (steps: readonly StoredStep[]): number => {
  const current = currentIndex(steps);
  return (current === -1 ? steps.length : current) - 1;
};

/**
 * Expected dates (D-273): the current step's is the previous completion (or the start) plus its typical duration; each
 * later step chains from the one before. Completed steps have none.
 */
export function schedule(
  steps: readonly StoredStep[],
  startedOn: string,
): { expected: (string | null)[]; nextDueOn: string | null } {
  let from = startedOn;
  const expected = steps.map((step) => {
    if (step.completedOn !== null) {
      from = step.completedOn;
      return null;
    }
    from = addDays(from, step.typicalDurationDays);
    return from;
  });
  const current = currentIndex(steps);
  return { expected, nextDueOn: current === -1 ? null : (expected[current] ?? null) };
}

/** The current step of an overdue tracker for the dashboard (`nextDueOn` is set exactly while a step is left). */
export function overdueStep(row: {
  steps: Prisma.JsonValue;
  nextDueOn: Date | null;
  file: DashboardProcessStep['file'];
}): DashboardProcessStep[] {
  const steps = trackerStepsOf(row.steps);
  const step = steps[currentIndex(steps)];
  if (!step || !row.nextDueOn) return [];
  const { id: stepId, nameAr, nameEn } = step;
  return [{ file: row.file, stepId, nameAr, nameEn, expectedOn: fromDbDate(row.nextDueOn) }];
}

/** The tracker's steps as the API shows them on `today` (the office's date), with who completed each. */
export function trackedSteps(
  steps: readonly StoredStep[],
  startedOn: string,
  today: string,
  names: ReadonlyMap<string, string>,
): TrackedStep[] {
  const { expected } = schedule(steps, startedOn);
  const current = currentIndex(steps);
  return steps.map(({ completedById, ...step }, index) => {
    const expectedOn = expected[index] ?? null;
    const isCurrent = index === current;
    return {
      ...step,
      completedBy:
        completedById === null
          ? null
          : { id: completedById, fullName: names.get(completedById) ?? '' },
      expectedOn,
      isCurrent,
      isOverdue: isCurrent && expectedOn !== null && expectedOn < today,
    };
  });
}
