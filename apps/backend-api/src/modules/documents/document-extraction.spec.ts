import { Readable } from 'node:stream';

import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { DocumentAccessService } from './document-access.service';
import { DocumentExtraction } from './document-extraction';
import type { DocumentRecordsService } from './document-records.service';
import { DocumentRetry } from './document-retry';
import type { AiJobs } from '../ai/ai-jobs';
import type { EmbeddingQueue } from '../embeddings/embedding-queue';
import { MIME } from './extraction/extract-text';
import { buildDocx, buildPdf } from './extraction/fixtures.test-helper';
import { ocr } from './extraction/ocr';
import { visionWithin } from './extraction/vision';
import type { UploadIntake } from './upload/upload-intake';
import type { ClientInfo } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import type { QueueProducer } from '../../common/queue/queue-producer';
import type { RealtimePublisher } from '../../common/realtime/realtime.publisher';
import type { StorageService } from '../../common/storage/storage.service';
import { AppConfig } from '../../config/app-config';
import { testEnv } from '../../config/env.fixture';
import { parseEnv } from '../../config/env.schema';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import { NotificationService } from '../notifications/notification.service';
import type { EntitlementsService } from '../subscriptions/entitlements.service';

jest.mock('./extraction/ocr', () => ({
  ...jest.requireActual<object>('./extraction/ocr'),
  ocr: jest.fn(),
}));
const mockedOcr = jest.mocked(ocr);
jest.mock('./extraction/vision', () => ({
  ...jest.requireActual<object>('./extraction/vision'),
  visionWithin: jest.fn(),
}));
const mockedVision = jest.mocked(visionWithin);

const JOB = { documentId: '01920000-0000-7000-8000-0000000000d1', versionNumber: 2 };
const WORDS = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');
const VERSION = {
  storageKey: 'k',
  mimeType: MIME.DOCX,
  createdById: 'u2',
  document: { officeId: 'o1', fileId: 'f1', documentType: 'PLEADING', name: 'Lease.docx' },
};

interface Setup {
  readonly version: unknown;
  readonly updated: number;
  readonly autoSummary: string;
  readonly body: Buffer;
  readonly enableOcr: boolean | null;
  /** Google Vision (D-142): credentials configured, the plan flag, the office opt-in, the month's pages left. */
  readonly vision: boolean;
  readonly visionPlan: boolean;
  readonly enableVisionOcr: boolean;
  readonly pagesLeft: number;
  readonly readOnly: boolean;
  readonly confidential: boolean;
}
const DEFAULTS: Setup = {
  version: VERSION,
  updated: 1,
  autoSummary: 'false',
  body: buildDocx([WORDS]),
  enableOcr: true,
  vision: false,
  visionPlan: true,
  enableVisionOcr: true,
  pagesLeft: 100,
  readOnly: false,
  confidential: false,
};

function extractionSetup(overrides: Partial<Setup> = {}) {
  const {
    version,
    updated,
    autoSummary,
    body,
    enableOcr,
    vision,
    visionPlan,
    enableVisionOcr,
    readOnly,
    confidential,
    pagesLeft,
  } = {
    ...DEFAULTS,
    ...overrides,
  };
  const tx = {
    document: { updateMany: jest.fn().mockResolvedValue({ count: updated }) },
    documentText: { upsert: jest.fn() },
  };
  const db = {
    documentVersion: { findFirst: jest.fn().mockResolvedValue(version) },
    documentText: { findFirst: jest.fn().mockResolvedValue(null) },
    document: {
      updateMany: jest.fn().mockResolvedValue({ count: updated }),
      findFirst: jest.fn().mockResolvedValue({ isConfidential: confidential }),
    },
    officeSettings: { findFirst: jest.fn().mockResolvedValue({ enableOcr, enableVisionOcr }) },
    user: {
      findFirstOrThrow: jest
        .fn()
        .mockResolvedValue({ uiLanguage: 'EN', role: 'LAWYER', isActive: true }),
    },
  };
  const realtime = { toUser: jest.fn() };
  const queues = { enqueue: jest.fn() };
  const storage = { getStream: jest.fn().mockResolvedValue(Readable.from([body])) };
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn() };
  const aiJobs = { enqueue: jest.fn().mockResolvedValue({ jobId: 'j1', status: 'QUEUED' }) };
  const embeddings = { document: jest.fn().mockResolvedValue(undefined) };
  const entitlements = {
    current: jest.fn().mockResolvedValue({ readOnly, features: { googleVisionOcr: visionPlan } }),
    visionPagesLeft: jest.fn().mockResolvedValue(pagesLeft),
  };
  const service = new DocumentExtraction(
    { db } as unknown as PrismaService,
    {
      run: (work: (t: unknown, after: (task: () => unknown) => void) => unknown) =>
        work(tx, (task) => void task()),
    } as unknown as UnitOfWork,
    storage as unknown as StorageService,
    realtime as unknown as RealtimePublisher,
    new AppConfig(
      parseEnv(
        testEnv({
          AI_AUTO_SUMMARY: autoSummary,
          ...(vision ? { GOOGLE_VISION_CREDENTIALS: 'vision-test-key' } : {}),
        }),
      ),
    ),
    logger as unknown as PinoLogger,
    entitlements as unknown as EntitlementsService,
    aiJobs as unknown as AiJobs,
    new NotificationService(queues as unknown as QueueProducer),
    embeddings as unknown as EmbeddingQueue,
  );
  return { service, tx, db, realtime, queues, storage, logger, entitlements, aiJobs, embeddings };
}

const LIVE_PROCESSING = {
  id: JOB.documentId,
  currentVersion: 2,
  status: 'PROCESSING',
  deletedAt: null,
};

describe('DocumentExtraction', () => {
  it("should keep a generated document's own text instead of reading the file back (D-283)", async () => {
    const { service, tx, db, storage } = extractionSetup();
    db.documentText.findFirst.mockResolvedValueOnce({ text: 'نص العقد', pageCount: null });
    await expect(service.run(JOB)).resolves.toBe('READY');
    expect(db.documentText.findFirst).toHaveBeenCalledWith({
      where: { ...JOB, ocrEngine: 'template' },
      select: { text: true, pageCount: true },
    });
    expect(storage.getStream).not.toHaveBeenCalled();
    expect(tx.documentText.upsert.mock.calls[0]?.[0]).toMatchObject({
      update: { text: 'نص العقد', ocrEngine: 'template' },
    });
  });

  it('should store the text, make the document READY and tell the uploader of the version', async () => {
    const { service, tx, db, realtime, embeddings } = extractionSetup();
    await expect(service.run(JOB)).resolves.toBe('READY');
    expect(db.documentVersion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ...JOB, document: LIVE_PROCESSING } }),
    );
    expect(tx.document.updateMany).toHaveBeenCalledWith({
      where: LIVE_PROCESSING,
      data: { status: 'READY', ocrStatus: 'DONE', processingErrorCode: null },
    });
    expect(tx.documentText.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ officeId: 'o1', ocrEngine: 'docx', versionNumber: 2 }),
      }),
    );
    expect(realtime.toUser).toHaveBeenCalledWith('u2', 'document.processed', {
      documentId: JOB.documentId,
      fileId: 'f1',
    });
    // The new text is embedded (D-271).
    expect(embeddings.document).toHaveBeenCalledWith(JOB.documentId);
  });

  it('should queue a summary for the uploader in their language when auto-summary is on (D-148)', async () => {
    const off = extractionSetup();
    await off.service.run(JOB);
    expect(off.aiJobs.enqueue).not.toHaveBeenCalled();
    const { service, aiJobs } = extractionSetup({ autoSummary: 'true' });
    await expect(service.run(JOB)).resolves.toBe('READY');
    expect(aiJobs.enqueue).toHaveBeenCalledWith({
      type: 'summarize-document',
      sourceType: 'DOCUMENT',
      sourceId: JOB.documentId,
      fields: { documentId: JOB.documentId, versionNumber: JOB.versionNumber, language: 'EN' },
      createdById: 'u2',
      dedupeKey: `summary:${JOB.documentId}:v${JOB.versionNumber}:EN`,
    });
  });

  it('should not queue an auto-summary for an uploader who may not use AI or is inactive', async () => {
    for (const user of [
      { uiLanguage: 'AR', role: 'EXTERNAL_COLLABORATOR', isActive: true },
      { uiLanguage: 'AR', role: 'LAWYER', isActive: false },
    ]) {
      const { service, aiJobs, db, logger } = extractionSetup({ autoSummary: 'true' });
      db.user.findFirstOrThrow.mockResolvedValueOnce(user);
      await expect(service.run(JOB)).resolves.toBe('READY');
      expect(aiJobs.enqueue).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        { documentId: JOB.documentId, code: 'AUTH-100' },
        'Auto-summary skipped',
      );
    }
  });

  it('should skip the auto-summary, not fail the document, when AI is off or the quota is used up', async () => {
    const quota = extractionSetup({ autoSummary: 'true' });
    quota.aiJobs.enqueue.mockRejectedValueOnce(new AppException('AUTH-103', 'Quota used up'));
    await expect(quota.service.run(JOB)).resolves.toBe('READY');
    expect(quota.logger.info).toHaveBeenCalledWith(
      { documentId: JOB.documentId, code: 'AUTH-103' },
      'Auto-summary skipped',
    );
    const broken = extractionSetup({ autoSummary: 'true' });
    broken.aiJobs.enqueue.mockRejectedValueOnce(new Error('redis down'));
    await expect(broken.service.run(JOB)).resolves.toBe('READY');
    expect(broken.logger.warn).toHaveBeenCalledWith(
      { documentId: JOB.documentId, error: 'Error' },
      'Auto-summary could not be queued',
    );
  });

  it('should change nothing for a version no longer processed, nor when the document moved on meanwhile', async () => {
    const gone = extractionSetup({ version: null });
    await expect(gone.service.run(JOB)).resolves.toBe('SUPERSEDED');
    expect(gone.storage.getStream).not.toHaveBeenCalled();
    const raced = extractionSetup({ updated: 0 });
    await expect(raced.service.run(JOB)).resolves.toBe('SUPERSEDED');
    expect(raced.tx.documentText.upsert).not.toHaveBeenCalled();
    expect(raced.realtime.toUser).not.toHaveBeenCalled();
  });

  it('should run images and scanned PDFs through OCR and keep the per-page confidence (D-139)', async () => {
    mockedOcr.mockResolvedValue({
      text: 'محكمة بداية رام الله',
      pageCount: 2,
      confidence: 88.5,
      pageConfidences: [91, null],
    });
    const image = extractionSetup({ version: { ...VERSION, mimeType: 'image/png' } });
    await expect(image.service.run(JOB)).resolves.toBe('READY');
    expect(mockedOcr).toHaveBeenLastCalledWith(expect.any(Buffer), 'image/png', {
      maxPages: 50,
      signal: expect.any(AbortSignal),
    });
    expect(image.tx.documentText.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          ocrEngine: 'tesseract',
          pageCount: 2,
          ocrConfidence: 88.5,
          pageConfidences: [91, null],
        }),
      }),
    );
    const scan = extractionSetup({
      version: { ...VERSION, mimeType: MIME.PDF },
      body: buildPdf(['p. 1', 'p. 2', 'p. 3']),
    });
    await expect(scan.service.run(JOB)).resolves.toBe('READY');
    expect(mockedOcr).toHaveBeenLastCalledWith(expect.any(Buffer), MIME.PDF, {
      maxPages: 50,
      pdfPageCount: 3,
      signal: expect.any(AbortSignal),
    });
  });

  it('should make a legacy .doc READY without text and without downloading it', async () => {
    const doc = extractionSetup({ version: { ...VERSION, mimeType: 'application/msword' } });
    await expect(doc.service.run(JOB)).resolves.toBe('NO_TEXT');
    expect(doc.storage.getStream).not.toHaveBeenCalled();
    expect(doc.tx.document.updateMany).toHaveBeenCalledWith({
      where: LIVE_PROCESSING,
      data: { status: 'READY', ocrStatus: 'NOT_NEEDED', processingErrorCode: null },
    });
    expect(doc.tx.documentText.upsert).not.toHaveBeenCalled();
    expect(doc.realtime.toUser).toHaveBeenCalledTimes(1);
  });

  it('should skip OCR for an office that switched it off', async () => {
    mockedOcr.mockClear();
    const off = extractionSetup({
      version: { ...VERSION, mimeType: 'image/jpeg' },
      enableOcr: false,
    });
    await expect(off.service.run(JOB)).resolves.toBe('NO_TEXT');
    expect(mockedOcr).not.toHaveBeenCalled();
    expect(off.storage.getStream).not.toHaveBeenCalled();
    expect(off.tx.documentText.upsert).not.toHaveBeenCalled();
  });

  it('should stop when the attempt was aborted', async () => {
    const { service, tx } = extractionSetup();
    const controller = new AbortController();
    controller.abort();
    await expect(service.run(JOB, controller.signal)).rejects.toThrow();
    expect(tx.document.updateMany).not.toHaveBeenCalled();
  });

  it('should mark a failed extraction FAILED with its code and tell the uploader, live and in-app', async () => {
    const { service, db, realtime, queues } = extractionSetup();
    await service.markFailed(JOB, 'VAL-005');
    expect(db.document.updateMany).toHaveBeenCalledWith({
      where: LIVE_PROCESSING,
      data: { status: 'FAILED', processingErrorCode: 'VAL-005' },
    });
    expect(realtime.toUser).toHaveBeenCalledTimes(1);
    expect(queues.enqueue).toHaveBeenCalledWith(
      'notification',
      'fan-out-notification',
      expect.objectContaining({
        userIds: ['u2'],
        type: 'DOCUMENT_FAILED',
        params: { documentId: JOB.documentId, name: 'Lease.docx', code: 'VAL-005' },
      }),
      expect.anything(),
    );
    await service.markFailed(JOB);
    expect(db.document.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { status: 'FAILED', processingErrorCode: 'EXT-002' } }),
    );
    const gone = extractionSetup({ version: null });
    await gone.service.markFailed(JOB);
    const raced = extractionSetup({ updated: 0 });
    await raced.service.markFailed(JOB);
    expect([...gone.realtime.toUser.mock.calls, ...raced.realtime.toUser.mock.calls]).toHaveLength(
      0,
    );
  });
});

describe('DocumentExtraction: Google Vision fallback (D-142)', () => {
  const IMAGE = { ...VERSION, mimeType: 'image/png' };
  const weak = { text: 'weak', pageCount: 2, confidence: 40, pageConfidences: [40, 40] };
  const strong = {
    text: 'محكمة',
    pageCount: 2,
    confidence: 95,
    pageConfidences: [95, 95],
    costUsd: '0.003000',
  };
  beforeEach(() => {
    mockedOcr.mockReset().mockResolvedValue(weak);
    mockedVision.mockReset().mockResolvedValue(strong);
  });
  const stored = (tx: ReturnType<typeof extractionSetup>['tx']) =>
    (tx.documentText.upsert.mock.calls[0]?.[0] as { create: Record<string, unknown> }).create;

  it('should re-read a weak scan with Vision when configured, on the plan, opted in and within budget', async () => {
    const { service, tx } = extractionSetup({ version: IMAGE, vision: true });
    await expect(service.run(JOB)).resolves.toBe('READY');
    expect(mockedVision).toHaveBeenCalledWith(expect.any(Buffer), 'image/png', {
      pages: 2,
      signal: expect.any(AbortSignal),
      config: expect.objectContaining({ endpoint: 'https://eu-vision.googleapis.com' }),
    });
    expect(stored(tx)).toMatchObject({
      ocrEngine: 'google-vision',
      ocrConfidence: 95,
      ocrCostUsd: '0.003000',
    });
  });

  it('should keep the Tesseract result when any condition is missing', async () => {
    for (const overrides of [
      { vision: false },
      { vision: true, visionPlan: false },
      { vision: true, enableVisionOcr: false },
      { vision: true, pagesLeft: 1 },
      { vision: true, readOnly: true },
      { vision: true, confidential: true },
    ]) {
      mockedVision.mockClear();
      const { service, tx } = extractionSetup({ version: IMAGE, ...overrides });
      await service.run(JOB);
      expect(mockedVision).not.toHaveBeenCalled();
      expect(stored(tx)).toMatchObject({ ocrEngine: 'tesseract', ocrCostUsd: null });
    }
  });

  it('should leave a confident scan to Tesseract, and try Vision when Tesseract read nothing', async () => {
    mockedOcr.mockResolvedValueOnce({ ...weak, confidence: 88 });
    await extractionSetup({ version: IMAGE, vision: true }).service.run(JOB);
    expect(mockedVision).not.toHaveBeenCalled();
    mockedOcr.mockResolvedValueOnce({
      text: '',
      pageCount: 1,
      confidence: null,
      pageConfidences: [null],
    });
    await extractionSetup({ version: IMAGE, vision: true }).service.run(JOB);
    expect(mockedVision).toHaveBeenCalledTimes(1);
  });

  it('should keep the Tesseract text when Vision fails, logging the provider code only', async () => {
    mockedVision.mockResolvedValueOnce({ failed: 'HTTP_503' });
    const { service, tx, logger } = extractionSetup({ version: IMAGE, vision: true });
    await expect(service.run(JOB)).resolves.toBe('READY');
    expect(logger.warn).toHaveBeenCalledWith(
      { documentId: JOB.documentId, code: 'HTTP_503' },
      'Google Vision failed; Tesseract result kept',
    );
    expect(stored(tx)).toMatchObject({ text: 'weak', ocrEngine: 'tesseract', ocrCostUsd: null });
  });

  it('should keep the Tesseract text but record the cost when Vision reads no better', async () => {
    for (const answer of [
      { ...strong, confidence: 30 },
      { ...strong, text: '', confidence: null },
    ]) {
      mockedVision.mockResolvedValueOnce(answer);
      const { service, tx } = extractionSetup({ version: IMAGE, vision: true });
      await service.run(JOB);
      expect(stored(tx)).toMatchObject({
        text: 'weak',
        ocrEngine: 'tesseract',
        ocrCostUsd: '0.003000',
      });
    }
  });

  it('should let the job abort through instead of keeping Tesseract', async () => {
    const controller = new AbortController();
    mockedVision.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new DOMException('aborted', 'AbortError'));
    });
    const { service } = extractionSetup({ version: IMAGE, vision: true });
    await expect(service.run(JOB, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('DocumentRetry', () => {
  function retrySetup(row: unknown, updated = 1) {
    const tx = {
      document: {
        findFirst: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn().mockResolvedValue({ count: updated }),
      },
      auditLog: { create: jest.fn() },
    };
    const queues = { enqueue: jest.fn() };
    const access = Object.create(DocumentAccessService.prototype) as DocumentAccessService;
    access.assertDocumentAccess = jest.fn().mockResolvedValue({ fileId: 'f1' });
    const context: Record<string, unknown> = { userId: 'u1', officeId: 'o1' };
    const retry = new DocumentRetry(
      { get: (key: string) => context[key] } as unknown as ClsService<RequestContext>,
      access,
      { get: jest.fn().mockResolvedValue('document') } as unknown as DocumentRecordsService,
      { recheck: jest.fn() } as unknown as UploadIntake,
      {
        run: (work: (t: unknown, after: (task: () => unknown) => void) => unknown) =>
          work(tx, (task) => void task()),
      } as unknown as UnitOfWork,
      queues as unknown as QueueProducer,
    );
    return { retry, tx, queues, context };
  }
  const client: ClientInfo = { ip: '127.0.0.1', userAgent: null, requestId: null };

  it('should send a failed extraction back to extraction and a failed scan back to the scan', async () => {
    const extraction = retrySetup({
      status: 'FAILED',
      currentVersion: 2,
      processingErrorCode: 'EXT-002',
    });
    await expect(extraction.retry.retry(JOB.documentId, client)).resolves.toBe('document');
    expect(extraction.tx.document.updateMany).toHaveBeenCalledWith({
      where: { id: JOB.documentId, status: 'FAILED', deletedAt: null },
      data: { status: 'PROCESSING', processingErrorCode: null },
    });
    expect(extraction.queues.enqueue).toHaveBeenCalledWith('ocr', 'process-document', JOB, {
      jobId: expect.stringMatching(/^process-.*-v2-retry-\d+$/),
    });
    const scan = retrySetup({ status: 'FAILED', currentVersion: 2, processingErrorCode: null });
    await scan.retry.retry(JOB.documentId, client);
    expect(scan.queues.enqueue).toHaveBeenCalledWith(
      'ocr',
      'scan-document',
      JOB,
      expect.anything(),
    );
  });

  it('should refuse anything but a failed document, also when another retry won the race', async () => {
    await expect(
      retrySetup({ status: 'READY' }).retry.retry(JOB.documentId, client),
    ).rejects.toMatchObject({ code: 'BIZ-016' });
    // An unreadable file (VAL-005) would only fail again.
    const unreadable = retrySetup({
      status: 'FAILED',
      currentVersion: 1,
      processingErrorCode: 'VAL-005',
    });
    await expect(unreadable.retry.retry(JOB.documentId, client)).rejects.toMatchObject({
      code: 'BIZ-016',
    });
    await expect(retrySetup(null).retry.retry(JOB.documentId, client)).rejects.toMatchObject({
      code: 'BIZ-016',
    });
    const raced = retrySetup({ status: 'FAILED', currentVersion: 1, processingErrorCode: null }, 0);
    await expect(raced.retry.retry(JOB.documentId, client)).rejects.toMatchObject({
      code: 'BIZ-016',
    });
    expect(raced.queues.enqueue).not.toHaveBeenCalled();
  });

  it('should need a caller in the context', async () => {
    const { retry, context } = retrySetup({
      status: 'FAILED',
      currentVersion: 1,
      processingErrorCode: null,
    });
    delete context['userId'];
    await expect(retry.retry(JOB.documentId, client)).rejects.toThrow('No office caller');
  });
});
