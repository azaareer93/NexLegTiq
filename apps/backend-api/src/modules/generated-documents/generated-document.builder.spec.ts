import { UnrecoverableError } from 'bullmq';

import { GeneratedDocumentBuilder } from './generated-document.builder';
import { AppException } from '../../common/errors/app.exception';
import { printPdf } from '../invoices/pdf/chromium';

jest.mock('../invoices/pdf/chromium', () => ({
  printPdf: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.7 fake')),
}));

const ID = '01920000-0000-7000-8000-000000000009';
const row = { id: ID, fileId: 'f1', templateId: 't1', format: 'PDF', createdById: 'u1' };
const template = {
  id: 't1',
  nameAr: 'إشعار: عدلي/1',
  nameEn: null,
  category: 'LEGAL_NOTICE',
  language: 'AR',
  body: '<p>{{client.fullName}} {{client.nationalId}}</p>',
  updatedAt: new Date('2026-12-01T10:00:00Z'),
};

function build({
  queued = row as object | null,
  count = 1,
  templateRow = template as object | null,
} = {}) {
  const tx = {
    document: { create: jest.fn() },
    documentVersion: { create: jest.fn() },
    documentText: { create: jest.fn() },
    generatedDocument: { updateMany: jest.fn().mockResolvedValue({ count }) },
  };
  const afterCommit: (() => Promise<unknown>)[] = [];
  const db = {
    generatedDocument: {
      findFirst: jest.fn().mockResolvedValue(queued),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    documentTemplate: { findFirst: jest.fn().mockResolvedValue(templateRow) },
  };
  const deps = {
    uow: {
      run: jest.fn(
        async (work: (t: unknown, a: (task: () => Promise<unknown>) => void) => unknown) =>
          work(tx, (task) => afterCommit.push(task)),
      ),
    },
    cls: { get: jest.fn(() => 'o1') },
    storage: {
      keyFor: jest.fn((...parts: string[]) => ['o1', ...parts].join('/')),
      put: jest.fn().mockResolvedValue(undefined),
    },
    intake: {
      assertRoomFor: jest.fn().mockResolvedValue(undefined),
      recheck: jest.fn().mockResolvedValue(undefined),
      discard: jest.fn().mockResolvedValue(undefined),
    },
    merge: { load: jest.fn().mockResolvedValue(new Map([['client.fullName', 'Omar']])) },
    cipher: { decrypt: jest.fn(() => JSON.stringify({ 'client.nationalId': '401' })) },
    timeline: { record: jest.fn() },
    audit: { log: jest.fn() },
    queues: { enqueue: jest.fn().mockResolvedValue(undefined) },
    logger: { setContext: jest.fn(), info: jest.fn(), error: jest.fn() },
  };
  const builder = new GeneratedDocumentBuilder(
    { db } as never,
    deps.uow as never,
    deps.cls as never,
    deps.storage as never,
    deps.intake as never,
    deps.merge as never,
    deps.cipher as never,
    deps.timeline as never,
    deps.audit as never,
    deps.queues as never,
    { chromiumPath: '/usr/bin/chromium' } as never,
    deps.logger as never,
  );
  return { builder, tx, db, afterCommit, ...deps };
}

const signal = new AbortController().signal;
/** Argument `index` of a mock's first call. */
const arg = (mock: jest.Mock, index: number) => mock.mock.calls[0]?.[index];

describe('GeneratedDocumentBuilder', () => {
  it('should print the filled template and store it as version 1 of a new document, then queue its scan', async () => {
    const { builder, tx, storage, intake, merge, cipher, timeline, audit, queues, afterCommit } =
      build();
    const result = await builder.run(
      { generatedDocumentId: ID, overrides: 'v1:sealed' },
      signal,
      false,
    );
    const documentId = result['documentId'] as string;
    expect(merge.load).toHaveBeenCalledWith({ fileId: 'f1', userId: 'u1', language: 'AR' });
    expect(cipher.decrypt).toHaveBeenCalledWith(
      'v1:sealed',
      `generated_documents.overrides:o1:${ID}`,
    );
    const page = jest.mocked(printPdf).mock.calls[0]?.[1] ?? '';
    expect(page).toContain('<bdi>Omar</bdi> <bdi>401</bdi>');
    expect(intake.assertRoomFor).toHaveBeenCalledWith(BigInt('%PDF-1.7 fake'.length));
    const key = arg(storage.put, 0) as string;
    expect(key).toMatch(new RegExp(`^o1/f1/${documentId}/[0-9a-f-]+\\.pdf$`));
    expect(intake.recheck).toHaveBeenCalledWith(tx, { fileId: 'f1' });
    expect(arg(tx.document.create, 0).data).toMatchObject({
      id: documentId,
      name: 'إشعار: عدلي/1',
      originalFilename: 'إشعار_ عدلي_1.pdf',
      documentType: 'LEGAL_NOTICE',
      status: 'SCANNING',
      mimeType: 'application/pdf',
      storageKey: key,
      uploadedById: 'u1',
    });
    expect(arg(tx.documentVersion.create, 0).data).toMatchObject({ versionNumber: 1 });
    expect(arg(tx.documentText.create, 0).data).toMatchObject({
      text: 'Omar 401',
      ocrEngine: 'template',
    });
    expect(arg(tx.generatedDocument.updateMany, 0)).toMatchObject({
      where: { id: ID, status: 'QUEUED' },
      data: {
        status: 'READY',
        documentId,
        missingFields: [],
        overriddenFields: ['client.nationalId'],
      },
    });
    expect(arg(timeline.record, 1)).toMatchObject({
      eventType: 'DOCUMENT_UPLOADED',
      sourceId: documentId,
      actorId: 'u1',
    });
    expect(arg(audit.log, 1)).toMatchObject({
      entityType: 'Document',
      action: 'CREATE',
      userId: 'u1',
      newValues: { generatedDocumentId: ID },
    });
    await afterCommit[0]?.();
    expect(queues.enqueue).toHaveBeenCalledWith(
      'ocr',
      'scan-document',
      { documentId, versionNumber: 1 },
      { jobId: `scan-${documentId}-v1` },
    );
  });

  it('should write a DOCX for a DOCX job, typed from the category', async () => {
    const { builder, tx } = build({
      queued: { ...row, format: 'DOCX' },
      templateRow: { ...template, category: 'RENTAL', nameAr: ' \u0001 ' },
    });
    await builder.run({ generatedDocumentId: ID }, signal, false);
    expect(arg(tx.document.create, 0).data).toMatchObject({
      documentType: 'CONTRACT_DRAFT',
      originalFilename: '_.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const other = build({
      queued: { ...row, format: 'DOCX' },
      templateRow: { ...template, category: 'OTHER' },
    });
    await other.builder.run({ generatedDocumentId: ID }, signal, false);
    expect(arg(other.tx.document.create, 0).data).toMatchObject({
      documentType: 'OTHER',
    });
  });

  it('should do nothing for a job no longer queued', async () => {
    const { builder, storage } = build({ queued: null });
    await expect(builder.run({ generatedDocumentId: ID }, signal, true)).resolves.toEqual({
      skipped: 'NOT_QUEUED',
    });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('should fail at once with the code of a business error (quota, archived file, template gone)', async () => {
    const { builder, intake, db, storage } = build();
    intake.assertRoomFor.mockRejectedValueOnce(new AppException('AUTH-103', 'Storage quota'));
    await expect(builder.run({ generatedDocumentId: ID }, signal, false)).rejects.toThrow(
      new UnrecoverableError('AUTH-103'),
    );
    expect(storage.put).not.toHaveBeenCalled();
    expect(db.generatedDocument.updateMany).toHaveBeenCalledWith({
      where: { id: ID, status: 'QUEUED' },
      data: { status: 'FAILED', errorCode: 'AUTH-103', completedAt: expect.any(Date) as unknown },
    });
    const gone = build({ templateRow: null });
    await expect(gone.builder.run({ generatedDocumentId: ID }, signal, false)).rejects.toThrow(
      'RES-001',
    );
  });

  it('should remove the stored file when the transaction fails, and mark FAILED only on the last attempt', async () => {
    const { builder, intake, db, storage } = build({ count: 0 });
    await expect(builder.run({ generatedDocumentId: ID }, signal, false)).rejects.toThrow(
      'Generation finished by another run',
    );
    expect(intake.discard).toHaveBeenCalledWith(arg(storage.put, 0));
    expect(db.generatedDocument.updateMany).not.toHaveBeenCalled();
    await expect(builder.run({ generatedDocumentId: ID }, signal, true)).rejects.toThrow();
    expect(arg(db.generatedDocument.updateMany, 0).data).toMatchObject({
      status: 'FAILED',
      errorCode: 'SYS-001',
    });
  });

  it('should log, not throw over, a failure to mark the job FAILED, and refuse to run without an office', async () => {
    const { builder, db, logger, cls } = build({ count: 0 });
    db.generatedDocument.updateMany.mockRejectedValueOnce(new Error('db down'));
    await expect(builder.run({ generatedDocumentId: ID }, signal, true)).rejects.toThrow(
      'Generation finished by another run',
    );
    expect(logger.error).toHaveBeenCalled();
    cls.get.mockReturnValue(undefined as never);
    await expect(
      builder.run({ generatedDocumentId: ID, overrides: 'v1:x' }, signal, false),
    ).rejects.toThrow('No office in the job context');
  });
});
