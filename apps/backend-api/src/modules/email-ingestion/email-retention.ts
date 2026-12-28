import { Injectable } from '@nestjs/common';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { PinoLogger } from 'nestjs-pino';

import { INGEST_EMAIL_JOB, ingestEmailJobId } from './email-jobs';
import { AuditService } from '../../common/audit/audit.service';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';

const DAY_MS = 86_400_000;
/** Ingested email bodies are kept 90 days (ops-security.md); attachments stay as documents. */
export const EMAIL_BODY_RETENTION_DAYS = 90;
/** Longer than any ingest attempt: an email still RECEIVED after this lost its job (an enqueue that failed after commit). */
const LOST_JOB_MS = 60 * 60 * 1000;
const BATCH = 500;

export interface RetentionResult {
  readonly bodiesRemoved: number;
  readonly dropped: number;
  readonly requeued: number;
}

/**
 * The hourly email housekeeping (D-300), across offices then per office in its own tenant context: bodies older than
 * 90 days are removed (`bodyPurgedAt`, shown as "content removed"); quarantined emails nobody reviewed within 90 days
 * are dropped with their staged attachments; RECEIVED emails whose job was lost are queued again.
 */
@Injectable()
export class EmailRetention {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantRunner,
    private readonly uow: UnitOfWork,
    private readonly storage: StorageService,
    private readonly queues: QueueProducer,
    private readonly audit: AuditService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(EmailRetention.name);
  }

  async run(now = new Date()): Promise<RetentionResult> {
    const cutoff = new Date(now.getTime() - EMAIL_BODY_RETENTION_DAYS * DAY_MS);
    const lost = new Date(now.getTime() - LOST_JOB_MS);
    // unscoped: housekeeping spans every office; each one's changes run in its own context below.
    const due = await this.prisma.unscoped().ingestedEmail.findMany({
      where: {
        OR: [
          { receivedAt: { lt: cutoff }, bodyText: { not: null } },
          { receivedAt: { lt: cutoff }, status: 'QUARANTINED' },
          { receivedAt: { lt: lost }, status: 'RECEIVED' },
        ],
      },
      distinct: ['officeId'],
      select: { officeId: true },
    });
    const total = { bodiesRemoved: 0, dropped: 0, requeued: 0 };
    for (const { officeId } of due) {
      try {
        const result = await this.tenant.run({ officeId: officeId as OfficeId }, () =>
          this.office(cutoff, lost, now),
        );
        total.bodiesRemoved += result.bodiesRemoved;
        total.dropped += result.dropped;
        total.requeued += result.requeued;
      } catch (error) {
        this.logger.error({ err: error, officeId }, 'Email housekeeping failed for an office');
      }
    }
    if (due.length > 0) this.logger.info(total, 'Email housekeeping applied');
    return total;
  }

  private async office(cutoff: Date, lost: Date, now: Date): Promise<RetentionResult> {
    const db = this.prisma.db;
    const stale = await db.ingestedEmail.findMany({
      where: { status: 'QUARANTINED', receivedAt: { lt: cutoff } },
      select: { id: true },
      take: BATCH,
    });
    const ids = stale.map(({ id }) => id);
    const keys: string[] = [];
    const { bodiesRemoved, dropped } = await this.uow.run(async (tx, afterCommit) => {
      const removed = await tx.ingestedEmail.updateMany({
        where: {
          receivedAt: { lt: cutoff },
          bodyText: { not: null },
          status: { not: 'QUARANTINED' },
        },
        data: { bodyText: null, bodyPurgedAt: now },
      });
      if (ids.length > 0) {
        const staged = await tx.ingestedEmailAttachment.findMany({
          where: { emailId: { in: ids }, status: 'STORED' },
          select: { storageKey: true },
        });
        keys.push(...staged.flatMap(({ storageKey }) => (storageKey ? [storageKey] : [])));
        await tx.ingestedEmailAttachment.updateMany({
          where: { emailId: { in: ids }, status: 'STORED' },
          data: { status: 'DISCARDED', storageKey: null },
        });
        await tx.ingestedEmail.updateMany({
          where: { id: { in: ids }, status: 'QUARANTINED' },
          data: { status: 'DROPPED', bodyText: null, bodyPurgedAt: now },
        });
      }
      if (removed.count > 0 || ids.length > 0) {
        await this.audit.log(tx, {
          entityType: 'IngestedEmail',
          action: 'DELETE',
          userId: null,
          newValues: {
            retentionDays: EMAIL_BODY_RETENTION_DAYS,
            bodiesRemoved: removed.count,
            quarantineExpired: ids,
          },
        });
      }
      for (const key of keys) {
        afterCommit(() => this.storage.delete(key), 'delete an expired quarantined attachment');
      }
      return { bodiesRemoved: removed.count, dropped: ids.length };
    });
    const pending = await db.ingestedEmail.findMany({
      where: { status: 'RECEIVED', receivedAt: { lt: lost } },
      select: { id: true },
      take: BATCH,
    });
    for (const { id } of pending) {
      // A new job id: the lost one may still be recorded (failed) under the first.
      await this.queues.enqueue(
        QUEUE.BATCH_INGEST,
        INGEST_EMAIL_JOB,
        { emailId: id },
        { jobId: `${ingestEmailJobId({ emailId: id })}-retry-${now.getTime()}` },
      );
    }
    return { bodiesRemoved, dropped, requeued: pending.length };
  }
}
