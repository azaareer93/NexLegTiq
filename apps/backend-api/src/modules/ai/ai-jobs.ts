import { Injectable } from '@nestjs/common';
import type { AiJob, AiJobAccepted } from '@nexlegtiq/shared-contracts';
import type { AiSourceType } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';

import { AiAccess } from './ai-access';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { isPrismaError } from '../../common/errors/prisma-error';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import type { JobFields } from '../../common/queue/tenant-job';
import { RealtimePublisher } from '../../common/realtime/realtime.publisher';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';

/** What a feature hands to the worker: its job name, what it is about, and the job's own fields (ids, language). */
export interface NewAiJob {
  readonly type: string;
  readonly sourceType?: AiSourceType;
  readonly sourceId?: string;
  readonly fields?: Readonly<Record<string, unknown>> & JobFields;
  /** Who the job is for when the system starts it (an auto-summary after OCR, D-148); else the caller. */
  readonly createdById?: string;
  /**
   * The same work asked again while it is queued or running joins that job instead of paying twice (D-148). Scoped to the
   * creator too: `GET /jobs/:id` shows a job to its creator only.
   */
  readonly dedupeKey?: string;
  /** Web-search research (D-256): needs the research provider, not the summary chain. */
  readonly research?: boolean;
  /** Voice note transcription (D-298): needs the speech provider, not the summary chain. */
  readonly speech?: boolean;
  /** The usage feature (e.g. `CASE_QA`): its plan flag and its quota are checked before queueing (D-297). */
  readonly feature?: string;
  /** Writes that commit with the new AiJob row (an audit row); not called when a live job is joined. */
  readonly onCreate?: (tx: ScopedTransaction, jobId: string) => Promise<void>;
}

const LIVE = ['QUEUED', 'RUNNING'] as const;

/** What an `ai` job carries besides the feature's fields: the AiJob row it moves. */
export interface AiJobData {
  readonly aiJobId: string;
}

/** What a job may keep as its result: ids (one or a list) and counts. */
export const AiJobResultSchema = z.record(
  z.string().max(64),
  z.union([z.uuid(), z.array(z.uuid()).max(100), z.number().int()]),
);

const JOB_SELECT = {
  id: true,
  type: true,
  status: true,
  sourceType: true,
  sourceId: true,
  errorCode: true,
  result: true,
  createdAt: true,
  updatedAt: true,
  finishedAt: true,
} satisfies Prisma.AiJobSelect;

/**
 * Asynchronous AI work (D-014, D-130): `enqueue` checks availability (AI-001/005, AUTH-102/103), writes the AiJob row
 * and queues `ai/<type>` after the commit; the HTTP answer is 202 `{jobId, status}`. The worker moves the row
 * (`start`/`succeed`/`fail`) and pushes `ai.job.completed|failed` to its creator. `GET /jobs/:id` shows a job to its
 * creator only — it may be about a file someone else cannot see.
 */
@Injectable()
export class AiJobs {
  constructor(
    private readonly access: AiAccess,
    private readonly uow: UnitOfWork,
    private readonly queues: QueueProducer,
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimePublisher,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async enqueue(job: NewAiJob): Promise<AiJobAccepted> {
    const userId = job.createdById ?? this.cls.get('userId');
    const officeId = this.cls.get('officeId');
    if (!userId || !officeId) throw new Error('No caller in the context of an AI job');
    await this.access.assertAvailable({
      research: job.research === true,
      speech: job.speech === true,
      ...(job.feature ? { feature: job.feature } : {}),
    });
    if (!job.dedupeKey) return this.create(job, officeId, userId, undefined);
    return this.joinOrCreate(job, officeId, userId, `${job.dedupeKey}:${userId}`);
  }

  /** The same work already queued or running for this user is joined, not paid for twice (D-148). */
  private async joinOrCreate(
    job: NewAiJob,
    officeId: string,
    userId: string,
    key: string,
  ): Promise<AiJobAccepted> {
    const live = await this.live(key);
    if (live) return live;
    try {
      return await this.create(job, officeId, userId, key);
    } catch (error) {
      // A racing request created the same live job first (partial unique index): join it.
      const joined = isPrismaError(error) && error.code === 'P2002' ? await this.live(key) : null;
      if (joined) return joined;
      throw error;
    }
  }

  private async live(dedupeKey: string): Promise<AiJobAccepted | null> {
    const row = await this.prisma.db.aiJob.findFirst({
      where: { dedupeKey, status: { in: [...LIVE] } },
      select: { id: true, status: true },
    });
    return row && { jobId: row.id, status: row.status };
  }

  private async create(
    { type, sourceType, sourceId, fields = {}, onCreate }: NewAiJob,
    officeId: string,
    userId: string,
    dedupeKey: string | undefined,
  ): Promise<AiJobAccepted> {
    const job = await this.uow.run(async (tx, afterCommit) => {
      const row = await tx.aiJob.create({
        data: { officeId, type, sourceType, sourceId, createdById: userId, dedupeKey },
        select: { id: true, status: true },
      });
      await onCreate?.(tx, row.id);
      afterCommit(
        () =>
          this.queues.enqueue<AiJobData>(
            QUEUE.AI,
            type,
            { ...fields, aiJobId: row.id },
            { jobId: row.id },
          ),
        `enqueue ai/${type}`,
      );
      return row;
    });
    return { jobId: job.id, status: job.status };
  }

  async get(id: string): Promise<AiJob> {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No caller in the context of an AI job');
    const job = await this.prisma.db.aiJob.findFirst({
      where: { id, createdById: userId },
      select: JOB_SELECT,
    });
    if (!job) throw new ResourceNotFoundException();
    return {
      ...job,
      result: (job.result as Record<string, unknown> | null) ?? null,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
      finishedAt: job.finishedAt?.toISOString() ?? null,
    };
  }

  /** The worker took the job; returns its creator (for the result notification), or null when it is not ours to run. */
  async start(id: string): Promise<{ createdById: string } | null> {
    const { count } = await this.prisma.db.aiJob.updateMany({
      where: { id, status: { in: ['QUEUED', 'RUNNING'] } },
      data: { status: 'RUNNING', attempts: { increment: 1 }, startedAt: new Date() },
    });
    if (count === 0) return null;
    return this.prisma.db.aiJob.findFirstOrThrow({ where: { id }, select: { createdById: true } });
  }

  /**
   * Only a RUNNING job succeeds: an attempt that finished after its timeout (the job FAILED or retried meanwhile) changes
   * nothing. `result` must hold ids and counts only (`AiJobResultSchema`) — never AI text, which may carry PII.
   */
  async succeed(id: string, result: Record<string, unknown>): Promise<void> {
    const checked = AiJobResultSchema.parse(result);
    const { count } = await this.prisma.db.aiJob.updateMany({
      where: { id, status: 'RUNNING' },
      data: { status: 'SUCCEEDED', result: checked, finishedAt: new Date() },
    });
    if (count === 0) return;
    const job = await this.prisma.db.aiJob.findFirstOrThrow({
      where: { id },
      select: { createdById: true },
    });
    this.realtime.toUser(job.createdById, 'ai.job.completed', { jobId: id });
  }

  async fail(id: string, errorCode: string): Promise<void> {
    const { count } = await this.prisma.db.aiJob.updateMany({
      where: { id, status: { not: 'SUCCEEDED' } },
      data: { status: 'FAILED', errorCode, finishedAt: new Date() },
    });
    if (count === 0) return;
    const job = await this.prisma.db.aiJob.findFirstOrThrow({
      where: { id },
      select: { createdById: true },
    });
    this.realtime.toUser(job.createdById, 'ai.job.failed', { jobId: id });
  }
}
