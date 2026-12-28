import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';

import { getQueue, QUEUE, workerOptions } from '../../../common/queue/queues';
import type { TenantJobData } from '../../../common/queue/tenant-job';
import { TenantProcessor } from '../../../common/queue/tenant-processor';
import { TenantRunner } from '../../../common/tenancy/tenant-runner';
import { PrismaService } from '../../../database/prisma.service';
import { EmailIntake } from '../email-intake';
import {
  EMAIL_RETENTION_JOB,
  EMAIL_RETENTION_SCHEDULE,
  INGEST_EMAIL_JOB,
  IngestEmailJobSchema,
} from '../email-jobs';
import type { IngestEmailJob } from '../email-jobs';
import { EmailRetention } from '../email-retention';

/**
 * The `batch-ingest` queue's consumer (D-300): `ingest-email` applies the sender rule to one email in its office;
 * `email-retention` (hourly scheduler, no office) removes old bodies, drops expired quarantine and re-queues lost jobs.
 */
@Injectable()
@Processor(QUEUE.BATCH_INGEST, workerOptions(QUEUE.BATCH_INGEST))
export class EmailIngestionProcessor
  extends TenantProcessor<IngestEmailJob>
  implements OnApplicationBootstrap
{
  protected readonly schema = IngestEmailJobSchema;

  constructor(
    tenant: TenantRunner,
    prisma: PrismaService,
    logger: PinoLogger,
    private readonly moduleRef: ModuleRef,
    private readonly intake: EmailIntake,
    private readonly retention: EmailRetention,
  ) {
    super(tenant, prisma, logger);
  }

  /** Registers (or updates) the hourly housekeeping; a Redis outage at boot is logged, not fatal. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      await getQueue(this.moduleRef, QUEUE.BATCH_INGEST).upsertJobScheduler(
        EMAIL_RETENTION_JOB,
        EMAIL_RETENTION_SCHEDULE,
        { name: EMAIL_RETENTION_JOB, data: {} },
      );
    } catch (error) {
      this.logger.warn({ err: error }, 'Email retention scheduler not registered');
    }
  }

  /** Housekeeping spans every office, so it runs before the tenant checks; only the scheduler's job (no office) may. */
  override async process(job: Job<IngestEmailJob & TenantJobData>): Promise<unknown> {
    if (job.name === EMAIL_RETENTION_JOB && !('officeId' in (job.data ?? {}))) {
      return this.retention.run();
    }
    return super.process(job);
  }

  protected handle(job: Job<IngestEmailJob & TenantJobData>): Promise<unknown> {
    if (job.name !== INGEST_EMAIL_JOB) return Promise.resolve('SKIPPED');
    return this.intake.run(job.data);
  }
}
