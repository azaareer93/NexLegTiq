import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import type { PinoLogger } from 'nestjs-pino';

import { OcrProcessor } from './ocr.processor';
import type { TenantRunner } from '../../../common/tenancy/tenant-runner';
import { AppConfig } from '../../../config/app-config';
import { testEnv } from '../../../config/env.fixture';
import { parseEnv } from '../../../config/env.schema';
import type { PrismaService } from '../../../database/prisma.service';
import type { VoiceNoteScan } from '../../voice-notes/voice-note-scan';
import type { ClientUploadScan } from '../client-upload-scan';
import type { DocumentExtraction } from '../document-extraction';
import type { DocumentScan } from '../document-scan';
import { UnreadableDocumentError } from '../extraction/extract-text';

const DATA = {
  officeId: '01920000-0000-7000-8000-0000000000a1',
  requestId: null,
  documentId: '01920000-0000-7000-8000-0000000000d1',
  versionNumber: 1,
};

function setup(env: Record<string, string> = {}) {
  const scan = {
    run: jest.fn().mockResolvedValue('CLEAN'),
    markFailed: jest.fn().mockResolvedValue(undefined),
  };
  const extraction = {
    run: jest.fn().mockResolvedValue('READY'),
    markFailed: jest.fn().mockResolvedValue(undefined),
  };
  const uploadScan = {
    run: jest.fn().mockResolvedValue('CLEAN'),
    markFailed: jest.fn().mockResolvedValue(undefined),
  };
  const voiceNoteScan = {
    run: jest.fn().mockResolvedValue('CLEAN'),
    markFailed: jest.fn().mockResolvedValue(undefined),
  };
  const tenant = { run: jest.fn((_ctx: unknown, work: () => Promise<unknown>) => work()) };
  const logger = { error: jest.fn(), warn: jest.fn() };
  const processor = new OcrProcessor(
    tenant as unknown as TenantRunner,
    {} as PrismaService,
    logger as unknown as PinoLogger,
    scan as unknown as DocumentScan,
    uploadScan as unknown as ClientUploadScan,
    voiceNoteScan as unknown as VoiceNoteScan,
    extraction as unknown as DocumentExtraction,
    new AppConfig(parseEnv(testEnv(env))),
  );
  return { processor, scan, uploadScan, voiceNoteScan, extraction, tenant, logger };
}

const job = (name: string, attemptsMade = 0) =>
  ({ name, data: DATA, attemptsMade, opts: { attempts: 3 } }) as unknown as Job;

type Internals = {
  handle(job: Job, signal: AbortSignal): Promise<unknown>;
  timeoutMs(policyMs: number): number;
  worker: { concurrency: number };
};

describe('OcrProcessor', () => {
  const signal = new AbortController().signal;

  it('should scan a voice note, and mark it FAILED after the last attempt (D-291)', async () => {
    const { processor, voiceNoteScan } = setup();
    const { documentId: voiceNoteId, officeId } = DATA;
    const scanJob = (data: object, attemptsMade = 0) =>
      ({ ...job('scan-voice-note', attemptsMade), data }) as unknown as Job;
    const payload = { officeId, requestId: null, voiceNoteId };
    const { handle } = processor as unknown as Internals;
    await expect(handle.call(processor, scanJob(payload), signal)).resolves.toEqual({
      outcome: 'CLEAN',
    });
    expect(voiceNoteScan.run).toHaveBeenCalledWith({ voiceNoteId }, signal);
    await expect(handle.call(processor, scanJob(DATA), signal)).rejects.toThrow(
      'Invalid job payload',
    );
    await processor.onFailed(scanJob(payload, 1), new Error('clamd'));
    await processor.onFailed(scanJob(DATA, 3), new Error('clamd'));
    expect(voiceNoteScan.markFailed).not.toHaveBeenCalled();
    await processor.onFailed(scanJob(payload, 3), new Error('clamd'));
    expect(voiceNoteScan.markFailed).toHaveBeenCalledWith({ voiceNoteId });
  });

  it('should scan, extract text and refuse unknown jobs', async () => {
    const { processor, scan, extraction } = setup();
    const handle = (name: string) => (processor as unknown as Internals).handle(job(name), signal);
    await expect(handle('scan-document')).resolves.toEqual({ outcome: 'CLEAN' });
    expect(scan.run).toHaveBeenCalledWith(
      { documentId: DATA.documentId, versionNumber: 1 },
      signal,
    );
    await expect(handle('process-document')).resolves.toEqual({ outcome: 'READY' });
    expect(extraction.run).toHaveBeenCalledWith(
      { documentId: DATA.documentId, versionNumber: 1 },
      signal,
    );
    await expect(handle('other')).rejects.toThrow('Unknown ocr job other');
  });

  it('should scan a client upload, mark it FAILED after its last attempt, and refuse a bad payload', async () => {
    const { processor, uploadScan, scan } = setup();
    const uploadJob = (attemptsMade: number) =>
      ({
        name: 'scan-client-upload',
        data: { officeId: DATA.officeId, requestId: null, uploadId: DATA.documentId },
        attemptsMade,
        opts: { attempts: 3 },
      }) as unknown as Job;
    const internals = processor as unknown as Internals;
    await expect(internals.handle(uploadJob(0), signal)).resolves.toEqual({ outcome: 'CLEAN' });
    expect(uploadScan.run).toHaveBeenCalledWith({ uploadId: DATA.documentId }, signal);
    await processor.onFailed(uploadJob(1), new Error('clamd down'));
    expect(uploadScan.markFailed).not.toHaveBeenCalled();
    await processor.onFailed(uploadJob(3), new Error('clamd down'));
    expect(uploadScan.markFailed).toHaveBeenCalledWith({ uploadId: DATA.documentId });
    // A document job whose payload is not a document's: refused, and never marks anything.
    const odd = { ...uploadJob(3), name: 'scan-document' } as unknown as Job;
    await expect(internals.handle(odd, signal)).rejects.toBeInstanceOf(UnrecoverableError);
    await processor.onFailed(odd, new Error('x'));
    expect(scan.markFailed).not.toHaveBeenCalled();
  });

  it('should fail an unreadable file at once and let other extraction errors be retried', async () => {
    const { processor, extraction } = setup();
    const handle = () =>
      (processor as unknown as Internals).handle(job('process-document'), signal);
    extraction.run.mockRejectedValueOnce(new UnreadableDocumentError('pdf'));
    await expect(handle()).rejects.toBeInstanceOf(UnrecoverableError);
    extraction.run.mockRejectedValueOnce(new Error('storage down'));
    await expect(handle()).rejects.toThrow('storage down');
  });

  it('should mark the failed step FAILED only after its last attempt', async () => {
    const { processor, scan, extraction, logger } = setup();
    await processor.onFailed(job('scan-document', 1), new Error('clamd down'));
    await processor.onFailed(job('process-document', 2), new Error('storage down'));
    await processor.onFailed(job('other', 3), new Error('x'));
    await processor.onFailed(undefined, new Error('x'));
    expect(scan.markFailed).not.toHaveBeenCalled();
    expect(extraction.markFailed).not.toHaveBeenCalled();
    await processor.onFailed(job('scan-document', 3), new Error('clamd down'));
    expect(scan.markFailed).toHaveBeenCalledWith({ documentId: DATA.documentId, versionNumber: 1 });
    await processor.onFailed(job('process-document', 0), new UnrecoverableError('VAL-005'));
    expect(extraction.markFailed).toHaveBeenCalledWith(
      { documentId: DATA.documentId, versionNumber: 1 },
      'VAL-005',
    );
    // A job BullMQ gave up on after stalling is final too (else the document stays PROCESSING).
    await processor.onFailed(
      job('process-document', 1),
      new Error('job stalled more than allowable limit'),
    );
    expect(extraction.markFailed).toHaveBeenLastCalledWith(
      { documentId: DATA.documentId, versionNumber: 1 },
      'EXT-002',
    );
    scan.markFailed.mockRejectedValueOnce(new Error('db down'));
    await processor.onFailed(job('scan-document', 0), new UnrecoverableError('bad'));
    expect(logger.error).toHaveBeenCalled();
  });

  it('should take concurrency and the attempt timeout from the configuration when set', () => {
    const configured = setup({
      OCR_WORKER_CONCURRENCY: '3',
      OCR_JOB_TIMEOUT_MS: '45000',
    }).processor;
    const internals = configured as unknown as Internals;
    Object.defineProperty(configured, 'worker', { value: { concurrency: 1 } });
    configured.onApplicationBootstrap();
    expect(internals.worker.concurrency).toBe(3);
    expect(internals.timeoutMs(120_000)).toBe(45_000);
    const defaults = setup().processor;
    Object.defineProperty(defaults, 'worker', { value: { concurrency: 2 } });
    defaults.onApplicationBootstrap();
    expect((defaults as unknown as Internals).worker.concurrency).toBe(2);
    expect((defaults as unknown as Internals).timeoutMs(120_000)).toBe(120_000);
  });
});
