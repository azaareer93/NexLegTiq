import type { ClsService } from 'nestjs-cls';

import { CaseQuestionsController } from './case-questions.controller';
import { CaseQuestionsService } from './case-questions.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import type { FieldCipher } from '../../common/crypto/field-cipher';
import { AppException } from '../../common/errors/app.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { AiAccess } from '../ai/ai-access';
import type { AiCache } from '../ai/ai-cache';
import type { AiExecutor } from '../ai/ai-executor';
import type { AiJobs, NewAiJob } from '../ai/ai-jobs';
import type { DocumentAccessService } from '../documents/document-access.service';
import type { CaseAccessService } from '../legal-files/case-access.service';

const FILE = '01920000-0000-7000-8000-000000000001';
const DOC = '01920000-0000-7000-8000-000000000002';
const QUEUED = { jobId: 'j1', status: 'QUEUED' };
const BODY = { question: 'Who is Layla Haddad?', language: 'EN' } as const;
const ANSWER = {
  status: 'NOT_FOUND',
  answer: null,
  citations: [],
  documentsSearched: 1,
  language: 'EN',
  provider: 'fake',
  model: 'fake-1',
  promptVersion: 'case-qa.v1',
  createdAt: '2026-12-23T09:00:00.000Z',
};

function setup({
  model = 'fake-embedding' as string | null,
  indexed = [{ id: DOC }],
  stored = { fileId: FILE, documentIds: [DOC], answer: ANSWER } as unknown,
  visible = 1,
  officeId = 'o1' as string | null,
} = {}) {
  const db = {
    document: {
      findMany: jest.fn().mockResolvedValue(indexed),
      count: jest.fn().mockResolvedValue(visible),
    },
  };
  const access = { assertEnabled: jest.fn() };
  const jobs = {
    enqueue: jest.fn((_job: NewAiJob) => Promise.resolve(QUEUED)),
    get: jest.fn().mockResolvedValue({}),
  };
  const files = { assertFileAccess: jest.fn() };
  const audit = { log: jest.fn() };
  const service = new CaseQuestionsService(
    access as unknown as AiAccess,
    { embeddingModel: model } as unknown as AiExecutor,
    jobs as unknown as AiJobs,
    { get: jest.fn().mockResolvedValue(stored) } as unknown as AiCache,
    files as unknown as CaseAccessService,
    { visibleWhere: () => ({ mine: true }) } as unknown as DocumentAccessService,
    { db } as unknown as PrismaService,
    audit as unknown as AuditService,
    { encrypt: () => 'v1:sealed' } as unknown as FieldCipher,
    { get: () => officeId } as unknown as ClsService<RequestContext>,
  );
  return {
    controller: new CaseQuestionsController(service),
    service,
    db,
    access,
    jobs,
    files,
    audit,
  };
}

describe('CaseQuestionsService (D-290)', () => {
  it('should queue the indexed documents the caller may see, with the question sealed', async () => {
    const { controller, db, jobs, files, audit } = setup();
    await expect(controller.ask(FILE, BODY)).resolves.toEqual(QUEUED);
    expect(files.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(db.document.findMany.mock.calls[0]?.[0].where).toEqual({
      AND: [
        { fileId: FILE, status: 'READY', chunks: { some: { model: 'fake-embedding' } } },
        { mine: true },
      ],
    });
    const job = jobs.enqueue.mock.calls[0]?.[0];
    expect(job).toMatchObject({
      type: 'case-question',
      fields: {
        fileId: FILE,
        language: 'EN',
        questionEncrypted: 'v1:sealed',
        documentIds: [DOC],
      },
      dedupeKey: expect.stringMatching(new RegExp(`^case-qa:${FILE}:EN:[0-9a-f]{64}$`)),
    });
    await job?.onCreate?.({} as never, 'j1');
    expect(audit.log).toHaveBeenCalledWith(
      {},
      {
        entityType: 'CaseQuestion',
        entityId: 'j1',
        action: 'CREATE',
        newValues: { fileId: FILE, language: 'EN', documents: 1 },
      },
    );
    expect(JSON.stringify([job, audit.log.mock.calls])).not.toContain('Haddad');
  });

  it('should answer BIZ-034 while embeddings are off or nothing visible is indexed', async () => {
    const off = setup({ model: null });
    await expect(off.service.ask(FILE, BODY)).rejects.toMatchObject({ code: 'BIZ-034' });
    expect(off.db.document.findMany).not.toHaveBeenCalled();
    const none = setup({ indexed: [] });
    await expect(none.service.ask(FILE, BODY)).rejects.toMatchObject({ code: 'BIZ-034' });
    expect(none.jobs.enqueue).not.toHaveBeenCalled();
  });

  it('should refuse first when AI is off for the office', async () => {
    const { service, access, files } = setup();
    access.assertEnabled.mockRejectedValue(new AppException('AI-005', 'off'));
    await expect(service.ask(FILE, BODY)).rejects.toMatchObject({ code: 'AI-005' });
    await expect(service.answer(FILE, 'j1')).rejects.toMatchObject({ code: 'AI-005' });
    expect(files.assertFileAccess).not.toHaveBeenCalled();
  });

  it('should give the asker the kept answer', async () => {
    const { controller, jobs } = setup();
    await expect(controller.answer(FILE, 'j1')).resolves.toEqual(ANSWER);
    expect(jobs.get).toHaveBeenCalledWith('j1');
  });

  it('should answer 404 for an expired answer, another file, or a document out of reach since', async () => {
    const other = { fileId: DOC, documentIds: [DOC], answer: ANSWER };
    for (const options of [{ stored: null }, { stored: other }, { visible: 0 }]) {
      await expect(setup(options).service.answer(FILE, 'j1')).rejects.toMatchObject({
        code: 'RES-001',
      });
    }
  });

  it('should fail loudly without an office in the context', async () => {
    await expect(setup({ officeId: null }).service.ask(FILE, BODY)).rejects.toThrow('No office');
  });
});
