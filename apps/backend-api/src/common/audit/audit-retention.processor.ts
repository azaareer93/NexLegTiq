import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { z } from 'zod';

import { PrismaService } from '../../database/prisma.service';
import {
  OFFICE_EXPORT_JOB,
  OfficeExportBuilder,
  OfficeExportJobSchema,
} from '../../modules/data-export/office-export.builder';
import type { OfficeExportJob } from '../../modules/data-export/office-export.builder';
import {
  GENERATE_DOCUMENT_JOB,
  GenerateDocumentJobSchema,
} from '../../modules/generated-documents/generated-document-rows';
import type { GenerateDocumentJob } from '../../modules/generated-documents/generated-document-rows';
import { GeneratedDocumentBuilder } from '../../modules/generated-documents/generated-document.builder';
import { InvoiceOverdueSweep } from '../../modules/invoices/invoice-overdue.sweep';
import {
  InvoicePdfJobSchema,
  InvoicePdfRenderer,
  RENDER_INVOICE_PDF_JOB,
} from '../../modules/invoices/pdf/invoice-pdf.renderer';
import type { InvoicePdfJob } from '../../modules/invoices/pdf/invoice-pdf.renderer';
import {
  OfficePurge,
  PURGE_OFFICES_JOB,
  PURGE_OFFICES_SCHEDULE,
} from '../../modules/office-deletion/office-purge';
import {
  ReceiptJobSchema,
  ReceiptPdfRenderer,
  RENDER_PAYMENT_RECEIPT_JOB,
} from '../../modules/platform-payments/receipt-pdf.renderer';
import type { ReceiptJob } from '../../modules/platform-payments/receipt-pdf.renderer';
import { getQueue, QUEUE, workerOptions } from '../queue/queues';
import type { TenantJobData } from '../queue/tenant-job';
import { TenantProcessor } from '../queue/tenant-processor';
import { TenantRunner } from '../tenancy/tenant-runner';

/** The payload under its own job's schema; another job's payload fails at once, as any bad payload (D-084). */
function payload<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new UnrecoverableError('Invalid job payload');
  return parsed.data;
}

export const PURGE_AUDIT_LOGS_JOB = 'purge-audit-logs';
/** Daily at 03:00 UTC, an hour after the reminder reconciliation. */
export const MARK_OVERDUE_INVOICES_JOB = 'mark-overdue-invoices';
/** Daily at 04:00 UTC: already past midnight in the markets' zones (Hebron is UTC+2/+3). */
export const OVERDUE_SCHEDULE = { pattern: '0 4 * * *', tz: 'UTC' } as const;
export const PURGE_SCHEDULE = { pattern: '0 3 * * *', tz: 'UTC' } as const;

/**
 * The `report` queue's single consumer for now (BullMQ gives every job of a queue to its workers — report jobs join this
 * processor when they arrive). `purge-audit-logs` (daily scheduler, no office) removes audit rows older than each office's
 * retention (D-060, D-136) through `nlq_purge_audit_logs`, the only DELETE the app role may cause on the log;
 * `mark-overdue-invoices` (daily, D-162); `purge-offices` (daily, D-251: offices past their deletion date); `render-invoice-pdf` (an office's job, MVP-92, D-171); `render-payment-receipt` (an office's job, MVP-170, D-174).
 * Office jobs pass when they match one of the job schemas; `handle` parses each by its job name.
 */
@Injectable()
@Processor(QUEUE.REPORT, workerOptions(QUEUE.REPORT))
export class AuditRetentionProcessor
  extends TenantProcessor<InvoicePdfJob | ReceiptJob | GenerateDocumentJob>
  implements OnApplicationBootstrap
{
  protected readonly schema = z.union([
    InvoicePdfJobSchema,
    ReceiptJobSchema,
    GenerateDocumentJobSchema,
  ]);

  constructor(
    tenant: TenantRunner,
    prisma: PrismaService,
    logger: PinoLogger,
    private readonly moduleRef: ModuleRef,
    private readonly overdue: InvoiceOverdueSweep,
    private readonly pdfs: InvoicePdfRenderer,
    private readonly receipts: ReceiptPdfRenderer,
    private readonly exports: OfficeExportBuilder,
    private readonly offices: OfficePurge,
    private readonly generated: GeneratedDocumentBuilder,
  ) {
    super(tenant, prisma, logger);
  }

  /** Registers (or updates) the daily purge; a Redis outage at boot is logged, not fatal. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const queue = getQueue(this.moduleRef, QUEUE.REPORT);
      await queue.upsertJobScheduler(PURGE_AUDIT_LOGS_JOB, PURGE_SCHEDULE, {
        name: PURGE_AUDIT_LOGS_JOB,
        data: {},
      });
      await queue.upsertJobScheduler(PURGE_OFFICES_JOB, PURGE_OFFICES_SCHEDULE, {
        name: PURGE_OFFICES_JOB,
        data: {},
      });
      await queue.upsertJobScheduler(MARK_OVERDUE_INVOICES_JOB, OVERDUE_SCHEDULE, {
        name: MARK_OVERDUE_INVOICES_JOB,
        data: {},
      });
    } catch (error) {
      this.logger.warn({ err: error }, 'Report schedulers not registered');
    }
  }

  /** The purge spans every office, so it runs before the tenant checks of `TenantProcessor.process`. */
  override async process(
    job: Job<(InvoicePdfJob | ReceiptJob | GenerateDocumentJob) & TenantJobData>,
  ): Promise<unknown> {
    if (job.name === PURGE_AUDIT_LOGS_JOB) return this.purge();
    // A platform job: only the scheduler's (no office in its data) may run it, never a job someone queued for an office.
    if (job.name === MARK_OVERDUE_INVOICES_JOB && !('officeId' in (job.data ?? {}))) {
      return this.overdue.run();
    }
    if (job.name === PURGE_OFFICES_JOB && !('officeId' in (job.data ?? {}))) {
      return this.offices.run();
    }
    return super.process(job);
  }

  protected handle(
    job: Job<(InvoicePdfJob | ReceiptJob | OfficeExportJob | GenerateDocumentJob) & TenantJobData>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const id = String(job.id);
    if (job.name === RENDER_INVOICE_PDF_JOB) {
      return this.pdfs.run(payload(InvoicePdfJobSchema, job.data), id, signal);
    }
    if (job.name === RENDER_PAYMENT_RECEIPT_JOB) {
      return this.receipts.run(payload(ReceiptJobSchema, job.data), id, signal);
    }
    if (job.name === OFFICE_EXPORT_JOB)
      return this.exports.run(payload(OfficeExportJobSchema, job.data));
    if (job.name === GENERATE_DOCUMENT_JOB) {
      const last = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
      return this.generated.run(payload(GenerateDocumentJobSchema, job.data), signal, last);
    }
    throw new UnrecoverableError(`Unknown report job ${job.name}`);
  }

  /** Every office, active or not: a suspended office's old rows age out too. */
  async purge(): Promise<{ readonly removed: number }> {
    // unscoped: the daily purge covers every office; the function limits each office to its own retention.
    const raw = this.prisma.unscoped();
    const offices = await raw.office.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
    let removed = 0;
    // One office per statement (and transaction): a first run over years of rows never holds one huge DELETE.
    for (const { id } of offices) {
      const [row] = await raw.$queryRaw<{ removed: number }[]>`
        SELECT nlq_purge_audit_logs(${id}::uuid) AS removed`;
      removed += row?.removed ?? 0;
    }
    this.logger.info({ removed }, 'Audit log retention applied');
    return { removed };
  }
}
