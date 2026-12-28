import type { Job } from 'bullmq';
import { ClsServiceManager } from 'nestjs-cls';
import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { EmailImporter } from './email-import';
import { EmailIntake } from './email-intake';
import { EMAIL_RETENTION_JOB, INGEST_EMAIL_JOB } from './email-jobs';
import { EmailRetention } from './email-retention';
import { EmailIngestionProcessor } from './workers/email-ingestion.processor';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import type { QueueProducer } from '../../common/queue/queue-producer';
import type { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { UploadIntake } from '../documents/upload/upload-intake';
import type { TimelineService } from '../timeline/timeline.service';

const OFFICE = '01920000-0000-7000-8000-00000000000a';
const OFFICE_B = '01920000-0000-7000-8000-00000000000b';
const EMAIL = '01920000-0000-7000-8000-0000000000e1';

const logger = () =>
  ({
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }) as unknown as PinoLogger & { warn: jest.Mock; error: jest.Mock };

type After = (task: () => unknown, label?: string) => void;
const uowOver = (tx: object) =>
  ({
    run: async (work: (t: object, after: After) => unknown) => {
      const after: (() => unknown)[] = [];
      const result = await work(tx, (task) => after.push(task));
      for (const task of after) await task();
      return result;
    },
  }) as unknown as UnitOfWork;

const cls = (values: Record<string, unknown>) =>
  ({ get: (key: string) => values[key] }) as unknown as ClsService<RequestContext>;

const received = (extra: object = {}) => ({
  id: EMAIL,
  fileId: 'f1',
  fromAddress: 'sami@office.test',
  messageId: '<m1@office.test>',
  subject: 'Notice',
  senderVerified: true,
  spamFlagged: false,
  ...extra,
});

function intakeOver({
  email = received() as object | null,
  file = { status: 'OPEN', deletedAt: null } as object | null,
  user = { id: 'u1' } as object | null,
  officeId = OFFICE,
} = {}) {
  const tx = {
    $queryRaw: jest.fn(),
    ingestedEmail: { findFirst: jest.fn().mockResolvedValue(email), update: jest.fn() },
    legalFile: { findFirst: jest.fn().mockResolvedValue(file) },
    user: { findFirst: jest.fn().mockResolvedValue(user) },
    ingestedEmailAttachment: {
      findMany: jest.fn().mockResolvedValue([{ storageKey: 'k1' }, { storageKey: null }]),
      updateMany: jest.fn(),
    },
  };
  const importer = { import: jest.fn().mockResolvedValue(2), discard: jest.fn() };
  const audit = { log: jest.fn() };
  const intake = new EmailIntake(
    cls({ officeId }),
    uowOver(tx),
    importer as unknown as EmailImporter,
    audit as unknown as AuditService,
    logger(),
  );
  return { intake, tx, importer, audit };
}

describe('EmailIntake', () => {
  it("should take in an office user's verified mail and import its attachments as that user", async () => {
    const { intake, tx, importer, audit } = intakeOver();
    await expect(intake.run({ emailId: EMAIL })).resolves.toBe('ACCEPTED');
    expect(tx.ingestedEmail.update.mock.calls[0][0].data).toEqual({
      status: 'ACCEPTED',
      senderUserId: 'u1',
    });
    expect(importer.import.mock.calls[0][2]).toMatchObject({ uploaderId: 'u1', fileId: 'f1' });
    expect(audit.log.mock.calls[0][1].newValues).toMatchObject({ documents: 2 });
  });

  it.each([
    ['an unknown sender', { user: null }, 'UNKNOWN_SENDER'],
    ['an empty From', { email: received({ fromAddress: '' }) }, 'UNKNOWN_SENDER'],
    ['an unverified domain', { email: received({ senderVerified: false }) }, 'UNVERIFIED_SENDER'],
    ['an archived file', { file: { status: 'ARCHIVED', deletedAt: null } }, 'FILE_ARCHIVED'],
  ])('should hold mail from %s', async (_label, over, reason) => {
    const { intake, tx, importer } = intakeOver(over);
    await expect(intake.run({ emailId: EMAIL })).resolves.toBe('QUARANTINED');
    expect(tx.ingestedEmail.update.mock.calls[0][0].data).toMatchObject({
      status: 'QUARANTINED',
      quarantineReason: reason,
    });
    expect(importer.import).not.toHaveBeenCalled();
  });

  it('should leave an email that is no longer RECEIVED as it is', async () => {
    const { intake, tx } = intakeOver({ email: null });
    await expect(intake.run({ emailId: EMAIL })).resolves.toBe('SKIPPED');
    expect(tx.ingestedEmail.update).not.toHaveBeenCalled();
  });

  it.each([
    ['gone', null],
    ['deleted', { status: 'OPEN', deletedAt: new Date() }],
  ])('should drop the email and its staged attachments when its file is %s', async (_l, file) => {
    const { intake, tx, importer } = intakeOver({ file });
    await expect(intake.run({ emailId: EMAIL })).resolves.toBe('SKIPPED');
    expect(tx.ingestedEmail.update.mock.calls[0][0].data).toMatchObject({ status: 'DROPPED' });
    expect(importer.discard).toHaveBeenCalledTimes(1);
    expect(importer.discard).toHaveBeenCalledWith('k1');
  });

  it('should refuse to run outside an office', async () => {
    await expect(intakeOver({ officeId: '' }).intake.run({ emailId: EMAIL })).rejects.toThrow(
      'No office',
    );
  });
});

const staged = (extra: object = {}) => ({
  id: 'a1',
  originalFilename: 'notice.pdf',
  sizeBytes: 2048n,
  storageKey: 'o/f/a1/x.pdf',
  mimeType: 'application/pdf',
  checksumSha256: 'c'.repeat(64),
  ...extra,
});

function importerOver({
  attachments = [staged()] as object[],
  folder = { id: 'folder-1' } as object | null,
  room = jest.fn().mockResolvedValue(undefined),
} = {}) {
  const tx = {
    ingestedEmailAttachment: {
      findMany: jest.fn().mockResolvedValue(attachments),
      update: jest.fn(),
    },
    documentFolder: { findFirst: jest.fn().mockResolvedValue(folder) },
    document: { create: jest.fn() },
    documentVersion: { create: jest.fn() },
  };
  const storage = { delete: jest.fn().mockResolvedValue(undefined) };
  const queues = { enqueue: jest.fn() };
  const timeline = { record: jest.fn() };
  const importer = new EmailImporter(
    { assertRoomFor: room } as unknown as UploadIntake,
    storage as unknown as StorageService,
    queues as unknown as QueueProducer,
    { log: jest.fn() } as unknown as AuditService,
    timeline as unknown as TimelineService,
  );
  const after: (() => unknown)[] = [];
  const run = () =>
    importer.import(tx as never, (task) => after.push(task), {
      emailId: EMAIL,
      officeId: OFFICE,
      fileId: 'f1',
      fromAddress: 'sami@office.test',
      subject: 'Notice',
      uploaderId: 'u1',
    });
  const flush = async () => {
    for (const task of after) await task();
  };
  return { importer, tx, storage, queues, timeline, run, flush };
}

describe('EmailImporter', () => {
  it('should make each stored attachment a scanned Correspondence document and record the timeline', async () => {
    const { tx, queues, timeline, run, flush } = importerOver({
      attachments: [staged(), staged({ id: 'a2', storageKey: null })],
    });
    await expect(run()).resolves.toBe(1);
    expect(tx.document.create.mock.calls[0][0].data).toMatchObject({
      folderId: 'folder-1',
      documentType: 'CORRESPONDENCE',
      status: 'SCANNING',
      uploadedById: 'u1',
    });
    expect(tx.ingestedEmailAttachment.update.mock.calls[0][0].data).toMatchObject({
      status: 'IMPORTED',
    });
    await flush();
    expect(queues.enqueue).toHaveBeenCalledTimes(1);
    expect(timeline.record.mock.calls[0][1]).toMatchObject({
      eventType: 'EMAIL_RECEIVED',
      payload: { from: 'sami@office.test', subject: 'Notice', attachments: 1 },
    });
  });

  it("should skip an attachment over the plan's storage, deleting its object, and file into no folder if none", async () => {
    const room = jest.fn().mockRejectedValue(new AppException('AUTH-103', 'full'));
    const { tx, storage, run, flush } = importerOver({ room, folder: null });
    await expect(run()).resolves.toBe(0);
    expect(tx.ingestedEmailAttachment.update.mock.calls[0][0].data).toEqual({
      status: 'SKIPPED',
      skipReason: 'AUTH-103',
      storageKey: null,
    });
    await flush();
    expect(storage.delete).toHaveBeenCalledWith('o/f/a1/x.pdf');
  });

  it('should pass on any other failure of the storage check', async () => {
    const room = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(importerOver({ room }).run()).rejects.toThrow('db down');
  });

  it('should discard a leftover object, ignoring a failure', async () => {
    const { importer, storage } = importerOver();
    storage.delete.mockRejectedValueOnce(new Error('gone'));
    await expect(importer.discard('k')).resolves.toBeUndefined();
  });
});

function retentionOver({
  offices = [{ officeId: OFFICE }] as { officeId: string }[],
  stale = [{ id: 'q1' }] as { id: string }[],
  removed = 3,
  pending = [{ id: 'r1' }] as { id: string }[],
} = {}) {
  const clsService = ClsServiceManager.getClsService<RequestContext>();
  const db = {
    ingestedEmail: {
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { status: string } }) =>
          Promise.resolve(where.status === 'QUARANTINED' ? stale : pending),
        ),
    },
  };
  const tx = {
    ingestedEmail: { updateMany: jest.fn().mockResolvedValue({ count: removed }) },
    ingestedEmailAttachment: {
      findMany: jest.fn().mockResolvedValue([{ storageKey: 'k1' }, { storageKey: null }]),
      updateMany: jest.fn(),
    },
  };
  const unscoped = { ingestedEmail: { findMany: jest.fn().mockResolvedValue(offices) } };
  const storage = { delete: jest.fn() };
  const queues = { enqueue: jest.fn() };
  const audit = { log: jest.fn() };
  const log = logger();
  const retention = new EmailRetention(
    { unscoped: () => unscoped, db } as unknown as PrismaService,
    new TenantRunner(clsService),
    uowOver(tx),
    storage as unknown as StorageService,
    queues as unknown as QueueProducer,
    audit as unknown as AuditService,
    log,
  );
  return { retention, tx, storage, queues, audit, log };
}

describe('EmailRetention', () => {
  const now = new Date('2026-12-28T12:00:00Z');

  it('should remove old bodies, drop expired quarantine and queue lost jobs again, per office', async () => {
    const { retention, tx, storage, queues, audit } = retentionOver();
    await expect(retention.run(now)).resolves.toEqual({
      bodiesRemoved: 3,
      dropped: 1,
      requeued: 1,
    });
    expect(tx.ingestedEmailAttachment.updateMany).toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(audit.log.mock.calls[0][1].newValues).toMatchObject({ quarantineExpired: ['q1'] });
    expect(queues.enqueue.mock.calls[0][3].jobId).toContain(`-retry-${now.getTime()}`);
  });

  it('should write nothing when an office has nothing due', async () => {
    const { retention, audit, tx } = retentionOver({ stale: [], removed: 0, pending: [] });
    await expect(retention.run(now)).resolves.toEqual({
      bodiesRemoved: 0,
      dropped: 0,
      requeued: 0,
    });
    expect(tx.ingestedEmailAttachment.findMany).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('should do nothing with no office due, and log one office failing without stopping the others', async () => {
    const idle = retentionOver({ offices: [] });
    await expect(idle.retention.run(now)).resolves.toEqual({
      bodiesRemoved: 0,
      dropped: 0,
      requeued: 0,
    });
    const { retention, tx, log } = retentionOver({
      offices: [{ officeId: OFFICE }, { officeId: OFFICE_B }],
    });
    tx.ingestedEmail.updateMany.mockRejectedValueOnce(new Error('locked'));
    const result = await retention.run(now);
    expect(result.bodiesRemoved).toBe(3);
    expect(log.error).toHaveBeenCalledTimes(1);
  });
});

describe('EmailIngestionProcessor', () => {
  function processorOver() {
    const upsertJobScheduler = jest.fn().mockResolvedValue({});
    const intake = { run: jest.fn().mockResolvedValue('ACCEPTED') };
    const retention = { run: jest.fn().mockResolvedValue({ bodiesRemoved: 0 }) };
    const log = logger();
    const processor = new EmailIngestionProcessor(
      new TenantRunner(ClsServiceManager.getClsService<RequestContext>()),
      {
        db: { office: { findFirst: jest.fn().mockResolvedValue({ isActive: true }) } },
      } as unknown as PrismaService,
      log,
      { get: () => ({ upsertJobScheduler }) } as never,
      intake as unknown as EmailIntake,
      retention as unknown as EmailRetention,
    );
    const job = (name: string, data: object) =>
      ({
        id: '1',
        name,
        queueName: 'batch-ingest',
        attemptsMade: 0,
        opts: { attempts: 3 },
        data,
      }) as unknown as Job<never>;
    return { processor, upsertJobScheduler, intake, retention, log, job };
  }

  it('should register the hourly housekeeping, and survive Redis being down at boot', async () => {
    const { processor, upsertJobScheduler, log } = processorOver();
    await processor.onApplicationBootstrap();
    expect(upsertJobScheduler).toHaveBeenCalledWith(EMAIL_RETENTION_JOB, expect.anything(), {
      name: EMAIL_RETENTION_JOB,
      data: {},
    });
    upsertJobScheduler.mockRejectedValueOnce(new Error('redis down'));
    await expect(processor.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalled();
  });

  it('should run the housekeeping for the scheduler only, and intake in the email office', async () => {
    const { processor, intake, retention, job } = processorOver();
    await processor.process(job(EMAIL_RETENTION_JOB, {}));
    expect(retention.run).toHaveBeenCalledTimes(1);
    await expect(
      processor.process(
        job(INGEST_EMAIL_JOB, { officeId: OFFICE, requestId: null, emailId: EMAIL }),
      ),
    ).resolves.toBe('ACCEPTED');
    expect(intake.run).toHaveBeenCalledWith(expect.objectContaining({ emailId: EMAIL }));
    await expect(
      processor.process(
        job(EMAIL_RETENTION_JOB, { officeId: OFFICE, requestId: null, emailId: EMAIL }),
      ),
    ).resolves.toBe('SKIPPED');
    expect(retention.run).toHaveBeenCalledTimes(1);
  });
});
