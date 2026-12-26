import type { ClsService } from 'nestjs-cls';

import { EvidenceSuggestionsService } from './evidence-suggestions.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { AppException } from '../../common/errors/app.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { AiAccess } from '../ai/ai-access';
import type { AiJobs } from '../ai/ai-jobs';
import type { DocumentAccessService } from '../documents/document-access.service';
import type { CaseAccessService } from '../legal-files/case-access.service';
import type { TimelineService } from '../timeline/timeline.service';

const FILE = 'f1';
const T = new Date('2026-12-20T08:00:00Z');
const QUEUED = { jobId: 'j1', status: 'QUEUED' };

const row = (o: object = {}) => ({
  id: 's1',
  claimId: 'c1',
  kind: 'SUPPORT',
  documentId: 'd1',
  versionNumber: 1,
  excerpt: 'The tenant paid',
  strength: 'STRONG',
  rationale: 'why',
  status: 'PROPOSED',
  language: 'EN',
  model: 'fake-1',
  decidedById: null,
  decidedAt: null,
  createdAt: T,
  document: { name: 'Letter' },
  ...o,
});
const MISSING = {
  kind: 'MISSING',
  documentId: null,
  versionNumber: null,
  excerpt: null,
  strength: null,
  document: null,
};

function setup({ role = 'LAWYER', found = row() as object | null, caller = true } = {}) {
  const context: Record<string, string> = caller ? { userId: 'u1', officeId: 'o1', role } : {};
  const db = {
    fileClaim: { count: jest.fn().mockResolvedValue(1) },
    document: { findMany: jest.fn().mockResolvedValue([{ id: 'd1', currentVersion: 3 }]) },
    documentText: { findMany: jest.fn().mockResolvedValue([{ documentId: 'd1' }]) },
    legalFile: { count: jest.fn().mockResolvedValue(0) },
    evidenceSuggestion: {
      findMany: jest.fn().mockResolvedValue([row(), row(MISSING)]),
      findFirst: jest.fn().mockResolvedValue(found),
      update: jest.fn(({ data }: { data: object }) => ({ ...found, ...data })),
      deleteMany: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'OPEN', deleted: false }]),
  };
  const access = { assertEnabled: jest.fn() };
  const jobs = { enqueue: jest.fn().mockResolvedValue(QUEUED) };
  const files = { assertFileAccess: jest.fn() };
  const audit = { log: jest.fn() };
  const timeline = { record: jest.fn() };
  const service = new EvidenceSuggestionsService(
    access as unknown as AiAccess,
    jobs as unknown as AiJobs,
    files as unknown as CaseAccessService,
    { visibleWhere: () => ({ deletedAt: null }) } as unknown as DocumentAccessService,
    { db } as unknown as PrismaService,
    { run: (work: (tx: typeof db) => unknown) => work(db) } as unknown as UnitOfWork,
    audit as unknown as AuditService,
    timeline as unknown as TimelineService,
    { get: (key: string) => context[key] } as unknown as ClsService<RequestContext>,
  );
  return { service, db, access, jobs, files, audit, timeline };
}

describe('EvidenceSuggestionsService (D-281)', () => {
  describe('request', () => {
    it('should queue the documents with text the caller may see', async () => {
      const { service, jobs, files } = setup();
      await expect(service.request(FILE, { language: 'AR' })).resolves.toEqual(QUEUED);
      expect(files.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
      expect(jobs.enqueue).toHaveBeenCalledWith({
        type: 'evidence-suggestions',
        // Checked against the plan's evidence flag before queueing (D-297).
        feature: 'EVIDENCE',
        fields: { fileId: FILE, language: 'AR', documentIds: ['d1'], seesConfidential: false },
        dedupeKey: 'evidence:f1:AR',
      });
    });

    it("should let the office manager and the file's people replace confidential proposals", async () => {
      const manager = setup({ role: 'OFFICE_MANAGER' });
      await manager.service.request(FILE, { language: 'EN' });
      expect(manager.db.legalFile.count).not.toHaveBeenCalled();
      const assigned = setup();
      assigned.db.legalFile.count.mockResolvedValue(1);
      await assigned.service.request(FILE, { language: 'EN' });
      for (const { jobs } of [manager, assigned]) {
        expect(jobs.enqueue.mock.calls[0]?.[0].fields.seesConfidential).toBe(true);
      }
    });

    it('should refuse before queueing: AI off, no claims, no document, no text', async () => {
      const off = setup();
      off.access.assertEnabled.mockRejectedValue(new AppException('AI-005', 'off'));
      await expect(off.service.request(FILE, { language: 'EN' })).rejects.toMatchObject({
        code: 'AI-005',
      });
      expect(off.files.assertFileAccess).not.toHaveBeenCalled();
      const noClaims = setup();
      noClaims.db.fileClaim.count.mockResolvedValue(0);
      await expect(noClaims.service.request(FILE, { language: 'EN' })).rejects.toMatchObject({
        code: 'VAL-001',
      });
      const noDocument = setup();
      noDocument.db.document.findMany.mockResolvedValue([]);
      const noText = setup();
      noText.db.documentText.findMany.mockResolvedValue([]);
      for (const { service, jobs } of [noDocument, noText]) {
        await expect(service.request(FILE, { language: 'EN' })).rejects.toMatchObject({
          code: 'BIZ-020',
        });
        expect(jobs.enqueue).not.toHaveBeenCalled();
      }
    });
  });

  it('should list supports with their document and missing items without one', async () => {
    const { service } = setup();
    const [support, missing] = await service.list(FILE);
    expect(support).toMatchObject({
      document: { id: 'd1', name: 'Letter', versionNumber: 1 },
      decidedAt: null,
      createdAt: T.toISOString(),
    });
    expect(support).not.toHaveProperty('documentId');
    expect(missing?.document).toBeNull();
  });

  it('should narrow confidential runs for everyone but the office manager', async () => {
    const lawyer = setup();
    await lawyer.service.list(FILE);
    expect(JSON.stringify(lawyer.db.evidenceSuggestion.findMany.mock.calls[0])).toContain(
      '"isConfidential":false',
    );
    const manager = setup({ role: 'OFFICE_MANAGER' });
    await manager.service.list(FILE);
    expect(JSON.stringify(manager.db.evidenceSuggestion.findMany.mock.calls[0])).not.toContain(
      'isConfidential',
    );
  });

  describe('decide', () => {
    it('should record an accepted support as the decision, in the audit and on the timeline', async () => {
      const { service, files, audit, timeline } = setup();
      await expect(service.decide(FILE, 's1', { status: 'ACCEPTED' })).resolves.toMatchObject({
        status: 'ACCEPTED',
        decidedById: 'u1',
        decidedAt: expect.any(String),
      });
      expect(files.assertFileAccess).toHaveBeenCalledWith(FILE, 'write');
      expect(audit.log.mock.calls[0]?.[1]).toMatchObject({
        entityType: 'EvidenceSuggestion',
        oldValues: { status: 'PROPOSED' },
        newValues: { status: 'ACCEPTED', documentId: 'd1' },
      });
      expect(timeline.record.mock.calls[0]?.[1]).toMatchObject({
        eventType: 'EVIDENCE_ACCEPTED',
        sourceType: 'Document',
        sourceId: 'd1',
      });
    });

    it('should leave the timeline alone for a rejection or a missing-evidence item', async () => {
      const rejected = setup();
      await rejected.service.decide(FILE, 's1', { status: 'REJECTED' });
      const missing = setup({ found: row(MISSING) });
      await missing.service.decide(FILE, 's1', { status: 'ACCEPTED' });
      for (const { audit, timeline } of [rejected, missing]) {
        expect(audit.log).toHaveBeenCalledTimes(1);
        expect(timeline.record).not.toHaveBeenCalled();
      }
    });

    it('should change nothing twice, and answer 404 for a suggestion out of sight', async () => {
      const same = setup({ found: row({ status: 'ACCEPTED', decidedAt: T }) });
      await same.service.decide(FILE, 's1', { status: 'ACCEPTED' });
      expect(same.db.evidenceSuggestion.update).not.toHaveBeenCalled();
      expect(same.audit.log).not.toHaveBeenCalled();
      await expect(
        setup({ found: null }).service.decide(FILE, 's1', { status: 'ACCEPTED' }),
      ).rejects.toMatchObject({ code: 'RES-001' });
      await expect(
        setup({ caller: false }).service.decide(FILE, 's1', { status: 'ACCEPTED' }),
      ).rejects.toThrow('No office caller');
    });
  });
});
