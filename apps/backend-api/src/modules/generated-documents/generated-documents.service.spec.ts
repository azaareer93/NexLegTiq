import { GeneratedDocumentsService } from './generated-documents.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';

const FILE = '01920000-0000-7000-8000-000000000001';
const TEMPLATE = '01920000-0000-7000-8000-000000000002';
const template = {
  id: TEMPLATE,
  nameAr: 'إشعار',
  nameEn: 'Notice',
  category: 'LEGAL_NOTICE',
  language: 'EN',
  body: '<p>{{client.fullName}} {{client.nationalId}}</p>',
  updatedAt: new Date('2026-12-01T10:00:00Z'),
};
const row = {
  id: 'g1',
  fileId: FILE,
  templateId: TEMPLATE,
  templateName: 'Notice',
  format: 'PDF',
  status: 'QUEUED',
  documentId: null,
  errorCode: null,
  missingFields: ['client.nationalId'],
  createdAt: new Date('2026-12-20T10:00:00Z'),
  completedAt: null,
};

function build({ found = template as object | null, context = true } = {}) {
  const tx = { generatedDocument: { create: jest.fn().mockResolvedValue(row) } };
  const afterCommit: (() => Promise<unknown>)[] = [];
  const db = {
    documentTemplate: { findFirst: jest.fn().mockResolvedValue(found) },
    generatedDocument: { findFirst: jest.fn().mockResolvedValue(row) },
  };
  const deps = {
    uow: {
      run: jest.fn(
        async (work: (t: unknown, a: (task: () => Promise<unknown>) => void) => unknown) =>
          work(tx, (task) => afterCommit.push(task)),
      ),
    },
    cls: {
      get: jest.fn((key: string) => (context ? { officeId: 'o1', userId: 'u1' }[key] : undefined)),
    },
    files: { assertFileAccess: jest.fn().mockResolvedValue(undefined) },
    merge: { load: jest.fn().mockResolvedValue(new Map([['client.fullName', 'Omar']])) },
    cipher: { encrypt: jest.fn(() => 'v1:sealed') },
    queues: { enqueue: jest.fn().mockResolvedValue(undefined) },
    audit: { log: jest.fn().mockResolvedValue(undefined) },
  };
  const service = new GeneratedDocumentsService(
    { db } as never,
    deps.uow as never,
    deps.cls as never,
    deps.files as never,
    deps.merge as never,
    deps.cipher as never,
    deps.queues as never,
    deps.audit as never,
  );
  return { service, tx, db, afterCommit, ...deps };
}

describe('GeneratedDocumentsService', () => {
  it('should preview the template filled from the file, listing what is still missing', async () => {
    const { service, files, merge } = build();
    await expect(service.preview(FILE, { templateId: TEMPLATE, overrides: {} })).resolves.toEqual({
      html: '<p><bdi>Omar</bdi> <span class="nlq-missing">__________</span></p>',
      fields: ['client.fullName', 'client.nationalId'],
      missingFields: ['client.nationalId'],
    });
    expect(files.assertFileAccess).toHaveBeenCalledWith(FILE, 'contribute');
    expect(merge.load).toHaveBeenCalledWith({ fileId: FILE, userId: 'u1', language: 'EN' });
  });

  it('should answer 404 for a template it cannot read', async () => {
    const { service } = build({ found: null });
    await expect(
      service.preview(FILE, { templateId: TEMPLATE, overrides: {} }),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  it('should record the job, audit field names only and queue it with the overrides encrypted', async () => {
    const { service, tx, audit, cipher, queues, afterCommit } = build();
    const overrides = { 'client.nationalId': '401234567' };
    const answer = await service.generate(
      FILE,
      { templateId: TEMPLATE, format: 'DOCX', overrides },
      { ip: '1.2.3.4' },
    );
    expect(answer).toMatchObject({
      id: 'g1',
      status: 'QUEUED',
      createdAt: '2026-12-20T10:00:00.000Z',
    });
    const data = tx.generatedDocument.create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({
      officeId: 'o1',
      fileId: FILE,
      templateId: TEMPLATE,
      templateName: 'Notice',
      templateUpdatedAt: template.updatedAt,
      language: 'EN',
      format: 'DOCX',
      fieldsUsed: ['client.fullName', 'client.nationalId'],
      missingFields: [],
      overriddenFields: ['client.nationalId'],
      createdById: 'u1',
    });
    const id = data.id as string;
    expect(JSON.stringify(audit.log.mock.calls[0])).not.toContain('401234567');
    expect(audit.log.mock.calls[0]?.[1]).toMatchObject({
      entityType: 'GeneratedDocument',
      action: 'CREATE',
      newValues: { overriddenFields: ['client.nationalId'] },
    });
    expect(cipher.encrypt).toHaveBeenCalledWith(
      JSON.stringify(overrides),
      `generated_documents.overrides:o1:${id}`,
    );
    expect(queues.enqueue).not.toHaveBeenCalled();
    await afterCommit[0]?.();
    expect(queues.enqueue).toHaveBeenCalledWith(
      'report',
      'generate-document',
      { generatedDocumentId: id, overrides: 'v1:sealed' },
      { jobId: `generate-document-${id}` },
    );
  });

  it('should queue a job without overrides when none was used', async () => {
    const { service, cipher, queues, afterCommit } = build();
    await service.generate(FILE, { templateId: TEMPLATE, format: 'PDF', overrides: {} }, {});
    await afterCommit[0]?.();
    expect(cipher.encrypt).not.toHaveBeenCalled();
    expect(queues.enqueue.mock.calls[0]?.[2]).toEqual({
      generatedDocumentId: expect.any(String) as unknown,
    });
  });

  it("should show a job of the file to whoever reads it, and 404 for another file's", async () => {
    const { service, files, db } = build();
    await expect(service.get(FILE, 'g1')).resolves.toMatchObject({ id: 'g1', completedAt: null });
    expect(files.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(db.generatedDocument.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 'g1', fileId: FILE },
    });
    db.generatedDocument.findFirst.mockResolvedValueOnce({
      ...row,
      completedAt: new Date('2026-12-20T10:01:00Z'),
    });
    await expect(service.get(FILE, 'g1')).resolves.toMatchObject({
      completedAt: '2026-12-20T10:01:00.000Z',
    });
    db.generatedDocument.findFirst.mockResolvedValueOnce(null);
    await expect(service.get(FILE, 'g2')).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  it('should fail loudly without a user or an office in the context', async () => {
    await expect(
      build({ context: false }).service.preview(FILE, { templateId: TEMPLATE, overrides: {} }),
    ).rejects.toThrow('No user in the request context');
    const { service, cls } = build();
    cls.get.mockImplementation((key: string) => (key === 'userId' ? 'u1' : undefined));
    await expect(
      service.generate(FILE, { templateId: TEMPLATE, format: 'PDF', overrides: {} }, {}),
    ).rejects.toThrow('No office in the request context');
  });
});
