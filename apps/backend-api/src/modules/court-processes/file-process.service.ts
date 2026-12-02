import { Injectable } from '@nestjs/common';
import type {
  CompleteProcessStepRequest,
  FileProcess,
  FileProcessTracker,
  StartFileProcessRequest,
} from '@nexlegtiq/shared-contracts';
import { wallClock } from '@nexlegtiq/shared-utils';
import { ClsService } from 'nestjs-cls';

import { PROCESS_ORDER, toCourtProcess } from './court-processes.service';
import {
  currentIndex,
  fromDbDate,
  lastCompletedIndex,
  libraryStepsOf,
  schedule,
  snapshot,
  toDbDate,
  trackedSteps,
  trackerStepsOf,
} from './process-steps';
import type { StoredStep } from './process-steps';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
  ValidationException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { FileProcessTracker as TrackerRow } from '../../generated/prisma/client';
import { lockFile } from '../file-participants/file-lock';
import { CaseAccessService } from '../legal-files/case-access.service';
import { TimelineService } from '../timeline/timeline.service';

const outOfOrder = () =>
  new BusinessRuleException(
    'BIZ-030',
    'Steps are completed and undone in order: the current step, or the last completed one',
  );

/**
 * The court process of a file (MVP-192, D-273): which processes fit it, the tracker (a snapshot of one), and its steps
 * completed and undone strictly in order. Reading follows reading the file; changing follows editing it.
 */
@Injectable()
export class FileProcessService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly access: CaseAccessService,
    private readonly audit: AuditService,
    private readonly timeline: TimelineService,
  ) {}

  async get(fileId: string, now = new Date()): Promise<FileProcess> {
    await this.access.assertFileAccess(fileId, 'read');
    const file = await this.prisma.db.legalFile.findFirstOrThrow({
      where: { id: fileId },
      select: { jurisdiction: true, fileType: true, court: { select: { courtType: true } } },
    });
    const courtType = file.court?.courtType;
    const [tracker, processes] = await Promise.all([
      this.prisma.db.fileProcessTracker.findFirst({ where: { fileId } }),
      this.prisma.db.localCourtProcess.findMany({
        where: {
          jurisdiction: file.jurisdiction,
          isActive: true,
          ...(courtType && { courtType }),
          OR: [{ fileType: null }, { fileType: file.fileType }],
        },
        // The office's own copies first (nulls last = platform rows after them).
        orderBy: [{ officeId: { sort: 'asc', nulls: 'last' } }, ...PROCESS_ORDER],
      }),
    ]);
    return {
      tracker:
        tracker &&
        (await this.present(this.prisma.db, tracker, await this.today(this.prisma.db, now))),
      suggestions: processes.map(toCourtProcess),
    };
  }

  /**
   * Starts the process on the file — on `startedOn` (today by default, never later) — or replaces the tracker while none
   * of its steps is completed (else BIZ-031). Any active process of the file's country may be chosen: the suggestions
   * advise, they do not restrict (D-273).
   */
  async start(
    fileId: string,
    { processId, startedOn: from }: StartFileProcessRequest,
    now = new Date(),
  ): Promise<FileProcessTracker> {
    await this.access.assertFileAccess(fileId, 'write');
    return this.uow.run(async (tx) => {
      await lockFile(tx, this.officeId(), fileId);
      const file = await tx.legalFile.findFirstOrThrow({
        where: { id: fileId },
        select: { jurisdiction: true },
      });
      const process = await tx.localCourtProcess.findFirst({
        where: { id: processId, isActive: true, jurisdiction: file.jurisdiction },
      });
      if (!process) {
        throw new ValidationException([
          { field: 'processId', message: 'validation.unknownProcess' },
        ]);
      }
      const before = await tx.fileProcessTracker.findFirst({ where: { fileId } });
      if (before && trackerStepsOf(before.steps).some((step) => step.completedOn !== null)) {
        throw new BusinessRuleException(
          'BIZ-031',
          'The court process is under way: undo its steps first',
        );
      }
      const steps = snapshot(libraryStepsOf(process.steps));
      const today = await this.today(tx, now);
      const startedOn = from ?? today;
      if (startedOn > today) throw invalidDate('validation.futureDate', 'startedOn');
      const data = {
        processId,
        courtType: process.courtType,
        nameAr: process.nameAr,
        nameEn: process.nameEn,
        steps,
        startedOn: toDbDate(startedOn),
        nextDueOn: dbDate(schedule(steps, startedOn).nextDueOn),
      };
      const tracker = before
        ? await tx.fileProcessTracker.update({ where: { id: before.id }, data })
        : await tx.fileProcessTracker.create({
            data: { ...data, fileId, officeId: this.officeId() },
          });
      await this.audit.log(tx, {
        entityType: 'FileProcessTracker',
        entityId: tracker.id,
        action: before ? 'UPDATE' : 'CREATE',
        oldValues: before && { processId: before.processId, nameEn: before.nameEn },
        newValues: { fileId, processId, nameEn: process.nameEn, startedOn },
      });
      return this.present(tx, tracker, today);
    });
  }

  /** Completes the current step (else BIZ-030): today by default, never in the future nor before the previous one. */
  async complete(
    fileId: string,
    stepId: string,
    body: CompleteProcessStepRequest,
    now = new Date(),
  ): Promise<FileProcessTracker> {
    return this.change(fileId, stepId, now, (steps, index, tracker, today) => {
      if (index !== currentIndex(steps)) throw outOfOrder();
      const completedOn = body.completedOn ?? today;
      const previous = steps[index - 1]?.completedOn ?? fromDbDate(tracker.startedOn);
      if (completedOn > today) throw invalidDate('validation.futureDate');
      if (completedOn < previous) throw invalidDate('validation.stepBeforePrevious');
      const step = steps[index] as StoredStep;
      steps[index] = {
        ...step,
        completedOn,
        completedById: this.userId(),
        note: body.note || null,
      };
      return {
        eventType: 'PROCESS_STEP_COMPLETED',
        payload: { stepId, stepAr: step.nameAr, stepEn: step.nameEn, completedOn },
        audit: { old: { completedOn: null }, next: { completedOn, hasNote: Boolean(body.note) } },
      };
    });
  }

  /** Undoes the last completed step (else BIZ-030). */
  async undo(fileId: string, stepId: string, now = new Date()): Promise<FileProcessTracker> {
    return this.change(fileId, stepId, now, (steps, index) => {
      if (index !== lastCompletedIndex(steps)) throw outOfOrder();
      const step = steps[index] as StoredStep;
      steps[index] = { ...step, completedOn: null, completedById: null, note: null };
      return {
        eventType: 'PROCESS_STEP_UNDONE',
        payload: { stepId, stepAr: step.nameAr, stepEn: step.nameEn },
        audit: { old: { completedOn: step.completedOn }, next: { completedOn: null } },
      };
    });
  }

  /** One transaction under the file's lock: the step changed in place, `nextDueOn`, a timeline event and an audit row. */
  private async change(
    fileId: string,
    stepId: string,
    now: Date,
    /** Changes `steps[index]` in place (or throws) and says what to record. */
    apply: (
      steps: StoredStep[],
      index: number,
      tracker: TrackerRow,
      today: string,
    ) => {
      eventType: 'PROCESS_STEP_COMPLETED' | 'PROCESS_STEP_UNDONE';
      payload: Record<string, string>;
      audit: { old: Record<string, unknown>; next: Record<string, unknown> };
    },
  ): Promise<FileProcessTracker> {
    await this.access.assertFileAccess(fileId, 'write');
    return this.uow.run(async (tx) => {
      await lockFile(tx, this.officeId(), fileId);
      const tracker = await tx.fileProcessTracker.findFirst({ where: { fileId } });
      if (!tracker) throw new ResourceNotFoundException();
      const steps = trackerStepsOf(tracker.steps);
      const index = steps.findIndex((step) => step.id === stepId);
      if (index === -1) throw new ResourceNotFoundException();
      const today = await this.today(tx, now);
      const { eventType, payload, audit } = apply(steps, index, tracker, today);
      const { nextDueOn } = schedule(steps, fromDbDate(tracker.startedOn));
      const updated = await tx.fileProcessTracker.update({
        where: { id: tracker.id },
        data: { steps, nextDueOn: dbDate(nextDueOn) },
      });
      await this.timeline.record(tx, {
        fileId,
        eventType,
        sourceType: 'FileProcessTracker',
        sourceId: tracker.id,
        payload,
      });
      await this.audit.log(tx, {
        entityType: 'FileProcessTracker',
        entityId: tracker.id,
        action: 'UPDATE',
        oldValues: { stepId, ...audit.old },
        newValues: { stepId, ...audit.next },
      });
      return this.present(tx, updated, today);
    });
  }

  /** The tracker as the API shows it on `today` (the office's date), naming who completed each step. */
  private async present(
    db: Pick<ScopedTransaction, 'user'>,
    row: TrackerRow,
    today: string,
  ): Promise<FileProcessTracker> {
    const steps = trackerStepsOf(row.steps);
    const ids = [...new Set(steps.flatMap((s) => (s.completedById ? [s.completedById] : [])))];
    const users = ids.length
      ? await db.user.findMany({
          where: { id: { in: ids } },
          select: { id: true, fullName: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.fullName]));
    const startedOn = fromDbDate(row.startedOn);
    const current = currentIndex(steps);
    return {
      id: row.id,
      processId: row.processId,
      courtType: row.courtType,
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      startedOn,
      currentStepId: current === -1 ? null : (steps[current]?.id ?? null),
      steps: trackedSteps(steps, startedOn, today, names),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** The office's calendar date (D-092). */
  private async today(db: Pick<ScopedTransaction, 'office'>, now: Date): Promise<string> {
    const { timezone } = await db.office.findFirstOrThrow({ select: { timezone: true } });
    return wallClock(now, timezone).date;
  }

  // Guarded routes always set these; a missing one is a programming error (500 SYS-001).
  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }

  private userId(): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No caller in the request context');
    return userId;
  }
}

const dbDate = (date: string | null): Date | null => (date === null ? null : toDbDate(date));

const invalidDate = (message: string, field = 'completedOn') =>
  new ValidationException([{ field, message }]);
