import { z } from 'zod';

/** `batch-ingest` queue: apply the sender rule to a received email (D-300); one job per email. */
export const INGEST_EMAIL_JOB = 'ingest-email';
export const IngestEmailJobSchema = z.object({ emailId: z.uuid() });
export type IngestEmailJob = z.infer<typeof IngestEmailJobSchema>;
export const ingestEmailJobId = (job: IngestEmailJob) => `ingest-email-${job.emailId}`;

/** `batch-ingest` queue, scheduler without an office: the 90-day body purge and recovery of lost jobs (D-300). */
export const EMAIL_RETENTION_JOB = 'email-retention';
/** Hourly at minute 25: cheap (indexed on `received_at`), and a lost ingest job is picked up within the hour. */
export const EMAIL_RETENTION_SCHEDULE = { pattern: '25 * * * *', tz: 'UTC' } as const;
