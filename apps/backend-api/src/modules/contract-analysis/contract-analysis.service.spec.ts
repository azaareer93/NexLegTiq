import { ContractAnalysisService } from './contract-analysis.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../database/prisma.service';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { AiAccess } from '../ai/ai-access';
import type { AiJobs, NewAiJob } from '../ai/ai-jobs';
import type { DocumentAccessService } from '../documents/document-access.service';

const DOC = '01920000-0000-7000-8000-000000000001';
const ROW = {
  id: '01920000-0000-7000-8000-000000000002',
  documentId: DOC,
  fileId: '01920000-0000-7000-8000-000000000003',
  versionNumber: 2,
  language: 'EN',
  jurisdiction: 'PALESTINE',
  riskScore: 40,
  riskLevel: 'MEDIUM',
  clauses: [],
  missingClauses: ['Governing law'],
  recommendations: [],
  droppedClauses: 0,
  provider: 'fake',
  model: 'fake-1',
  promptVersion: 'contract-analysis.v1',
  chunks: 1,
  createdAt: new Date('2026-12-06T10:00:00Z'),
};

function setup({
  status = 'READY',
  stored = [] as object[],
  withText = 1,
  assertDocumentAccess = jest.fn().mockResolvedValue({}),
} = {}) {
  const db = {
    document: { findFirstOrThrow: jest.fn().mockResolvedValue({ status, currentVersion: 2 }) },
    contractAnalysis: { findMany: jest.fn().mockResolvedValue(stored) },
    documentText: { count: jest.fn().mockResolvedValue(withText) },
  };
  const access = { assertEnabled: jest.fn() };
  const jobs = {
    enqueue: jest.fn().mockResolvedValue({ jobId: 'j1', status: 'QUEUED' }),
  };
  const audit = { log: jest.fn() };
  const service = new ContractAnalysisService(
    access as unknown as AiAccess,
    { assertDocumentAccess } as unknown as DocumentAccessService,
    jobs as unknown as AiJobs,
    { db } as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { service, db, access, jobs, audit };
}

describe('ContractAnalysisService (D-282)', () => {
  it('should queue an analysis of the current version and audit it with the job', async () => {
    const { service, jobs, audit, access } = setup();
    await expect(service.request(DOC, { language: 'AR' })).resolves.toEqual({
      status: 202,
      accepted: { jobId: 'j1', status: 'QUEUED' },
    });
    expect(access.assertEnabled).toHaveBeenCalled();
    const job = jobs.enqueue.mock.calls[0]?.[0] as NewAiJob;
    expect(job).toMatchObject({
      type: 'analyze-contract',
      sourceType: 'DOCUMENT',
      sourceId: DOC,
      fields: { documentId: DOC, versionNumber: 2, language: 'AR' },
      dedupeKey: `contract:${DOC}:v2:AR`,
    });
    await job.onCreate?.({} as ScopedTransaction, 'j1');
    expect(audit.log).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ entityType: 'ContractAnalysis', entityId: 'j1', action: 'CREATE' }),
    );
  });

  it('should answer 200 with a stored analysis, and queue again when forced', async () => {
    const { service, jobs } = setup({ stored: [ROW] });
    await expect(service.request(DOC, { language: 'EN' })).resolves.toEqual({
      status: 200,
      analysis: { ...ROW, createdAt: '2026-12-06T10:00:00.000Z' },
    });
    expect(jobs.enqueue).not.toHaveBeenCalled();
    await expect(service.request(DOC, { language: 'EN', force: true })).resolves.toMatchObject({
      status: 202,
    });
    expect(jobs.enqueue.mock.calls[0]?.[0]).toMatchObject({
      fields: { force: true },
      // Never joins a plain job: that would answer with the old analysis.
      dedupeKey: `contract:${DOC}:v2:EN:force`,
    });
  });

  it('should refuse a quarantined, unready or text-less document', async () => {
    await expect(
      setup({ status: 'QUARANTINED' }).service.request(DOC, { language: 'EN' }),
    ).rejects.toMatchObject({ code: 'STO-004' });
    await expect(
      setup({ status: 'PROCESSING' }).service.request(DOC, { language: 'EN' }),
    ).rejects.toMatchObject({ code: 'BIZ-015' });
    await expect(
      setup({ withText: 0 }).service.request(DOC, { language: 'EN' }),
    ).rejects.toMatchObject({ code: 'BIZ-020' });
  });

  it('should list the newest analysis per language, after the document access check', async () => {
    const { service, db } = setup({ stored: [ROW] });
    await expect(service.latest(DOC)).resolves.toHaveLength(1);
    expect(db.contractAnalysis.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { documentId: DOC, versionNumber: 2, promptVersion: 'contract-analysis.v1' },
      distinct: ['language'],
    });
    const denied = setup({ assertDocumentAccess: jest.fn().mockRejectedValue(new Error('404')) });
    await expect(denied.service.latest(DOC)).rejects.toThrow('404');
  });
});
