import type { ClsService } from 'nestjs-cls';

import type { TranscriptionAccess } from './transcription-access';
import { VoiceNoteTranscriptsService } from './voice-note-transcripts.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { RequestContext } from '../../../common/context/request-context';
import { AppException } from '../../../common/errors/app.exception';
import type { PrismaService } from '../../../database/prisma.service';
import type { UnitOfWork } from '../../../database/unit-of-work';
import type { AiJobs, NewAiJob } from '../../ai/ai-jobs';
import type { CaseAccessService } from '../../legal-files/case-access.service';

const JOB = '01920000-0000-7000-8000-0000000009b1';
const row = (extra: object = {}) => ({
  id: 'v1',
  status: 'READY',
  isConfidential: false,
  transcriptStatus: 'NONE',
  transcriptText: null,
  transcriptLanguage: null,
  transcriptSeconds: null,
  transcriptErrorCode: null,
  transcriptJobId: null,
  transcribedAt: null,
  transcriptEditedAt: null,
  transcriptEditedBy: null,
  updatedAt: new Date('2026-12-27T08:00:00Z'),
  authorId: 'u1',
  ...extra,
});

function setup({
  role = 'LAWYER',
  userId = 'u1',
  permissions = ['view:all:cases', 'edit:any:case', 'use:ai'] as readonly string[],
  note = row() as object | null,
  assigned = 1,
  liveJob = null as object | null,
  claimed = 1,
} = {}) {
  const voiceNote = {
    findFirst: jest.fn().mockResolvedValue(note),
    findFirstOrThrow: jest.fn().mockResolvedValue(note),
    updateMany: jest.fn().mockResolvedValue({ count: claimed }),
  };
  const db = {
    voiceNote,
    legalFile: { count: jest.fn().mockResolvedValue(assigned) },
    aiJob: { findFirst: jest.fn().mockResolvedValue(liveJob) },
  };
  const audit = { log: jest.fn() };
  const jobs = {
    enqueue: jest.fn(async (job: NewAiJob) => {
      await job.onCreate?.(db as never, JOB);
      return { jobId: JOB, status: 'QUEUED' };
    }),
  };
  const transcription = { assertEnabled: jest.fn() };
  const context: Record<string, unknown> = { officeId: 'o1', userId, role, permissions };
  const service = new VoiceNoteTranscriptsService(
    { get: (key: string) => context[key] } as unknown as ClsService<RequestContext>,
    { db } as unknown as PrismaService,
    { run: (work: (tx: typeof db) => unknown) => work(db) } as unknown as UnitOfWork,
    { assertFileAccess: jest.fn() } as unknown as CaseAccessService,
    transcription as unknown as TranscriptionAccess,
    jobs as unknown as AiJobs,
    audit as unknown as AuditService,
  );
  return { service, voiceNote, jobs, audit, transcription, db };
}

describe('VoiceNoteTranscriptsService (D-298)', () => {
  it('should queue the job, mark the note PENDING with it and audit the request, in one transaction', async () => {
    const { service, jobs, voiceNote, audit, transcription } = setup();
    await expect(service.request('f1', 'v1', { language: 'AR' })).resolves.toEqual({
      jobId: JOB,
      status: 'QUEUED',
    });
    expect(transcription.assertEnabled).toHaveBeenCalled();
    expect(jobs.enqueue.mock.calls[0]?.[0]).toMatchObject({
      type: 'transcribe-voice-note',
      feature: 'TRANSCRIPTION',
      speech: true,
      fields: { voiceNoteId: 'v1', language: 'AR' },
    });
    expect(voiceNote.updateMany).toHaveBeenCalledWith({
      where: { id: 'v1', transcriptStatus: 'NONE', updatedAt: new Date('2026-12-27T08:00:00Z') },
      data: { transcriptStatus: 'PENDING', transcriptJobId: JOB, transcriptErrorCode: null },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entityType: 'VoiceNote',
        action: 'UPDATE',
        newValues: { fileId: 'f1', transcriptStatus: 'PENDING', language: 'AR', aiJobId: JOB },
      }),
    );
  });

  it('should join a transcription still running instead of paying twice, and refuse a done one', async () => {
    const running = setup({
      note: row({ transcriptStatus: 'PENDING', transcriptJobId: JOB, updatedAt: new Date() }),
      liveJob: { id: JOB, status: 'RUNNING' },
    });
    await expect(running.service.request('f1', 'v1', { language: 'AUTO' })).resolves.toEqual({
      jobId: JOB,
      status: 'RUNNING',
    });
    expect(running.jobs.enqueue).not.toHaveBeenCalled();
    await expect(
      setup({ note: row({ transcriptStatus: 'DONE', transcriptText: 'x' }) }).service.request(
        'f1',
        'v1',
        { language: 'AUTO' },
      ),
    ).rejects.toMatchObject({ code: 'BIZ-035' });
    // Another request won the note first: this one's job row rolls back.
    await expect(
      setup({ claimed: 0 }).service.request('f1', 'v1', { language: 'AUTO' }),
    ).rejects.toMatchObject({ code: 'BIZ-035' });
  });

  it('should refuse a confidential note, one not clean, the office switched off, and a caller without use:ai', async () => {
    const ask = (options: Parameters<typeof setup>[0]) =>
      setup(options).service.request('f1', 'v1', { language: 'AUTO' });
    await expect(ask({ note: row({ isConfidential: true }) })).rejects.toMatchObject({
      code: 'BIZ-036',
    });
    await expect(ask({ note: row({ status: 'SCANNING' }) })).rejects.toMatchObject({
      code: 'BIZ-015',
    });
    await expect(ask({ note: row({ status: 'QUARANTINED' }) })).rejects.toMatchObject({
      code: 'STO-004',
    });
    await expect(ask({ permissions: ['view:all:cases', 'edit:any:case'] })).rejects.toMatchObject({
      code: 'AUTH-100',
    });
    const off = setup();
    off.transcription.assertEnabled.mockRejectedValue(new AppException('AI-005', 'off'));
    await expect(off.service.request('f1', 'v1', { language: 'AUTO' })).rejects.toMatchObject({
      code: 'AI-005',
    });
    expect(off.jobs.enqueue).not.toHaveBeenCalled();
    // Someone off the file never finds a confidential note (404, D-291).
    const offFile = setup({ assigned: 0, role: 'SENIOR_LAWYER', userId: 'sl' });
    await offFile.service.get('f1', 'v1');
    expect(offFile.voiceNote.findFirst.mock.calls[0]?.[0].where).toEqual({
      id: 'v1',
      fileId: 'f1',
      isConfidential: false,
    });
    await expect(setup({ note: null }).service.get('f1', 'v1')).rejects.toMatchObject({
      code: 'RES-001',
    });
  });

  it('should let the author, OM and SL correct a DONE transcript, audited without the text', async () => {
    const done = row({ transcriptStatus: 'DONE', transcriptText: 'the hearing is on Sunday' });
    for (const [role, userId] of [
      ['LAWYER', 'u1'],
      ['OFFICE_MANAGER', 'om'],
      ['SENIOR_LAWYER', 'sl'],
    ] as const) {
      const { service, voiceNote, audit } = setup({ role, userId, note: done });
      await expect(
        service.update('f1', 'v1', { text: 'the hearing is on Monday' }),
      ).resolves.toMatchObject({ voiceNoteId: 'v1', status: 'DONE', canEdit: true });
      expect(voiceNote.updateMany.mock.calls[0]?.[0]).toMatchObject({
        where: { id: 'v1', transcriptStatus: 'DONE' },
        data: { transcriptText: 'the hearing is on Monday', transcriptEditedById: userId },
      });
      const entry = audit.log.mock.calls[0]?.[1];
      expect(entry).toMatchObject({
        oldValues: { transcriptLength: 24 },
        newValues: { fileId: 'f1', transcriptLength: 24, transcriptEdited: true },
      });
      expect(JSON.stringify(entry)).not.toContain('Monday');
    }
    await expect(
      setup({ userId: 'u2', note: done }).service.update('f1', 'v1', { text: 'x' }),
    ).rejects.toMatchObject({ code: 'AUTH-100' });
    await expect(setup().service.update('f1', 'v1', { text: 'x' })).rejects.toMatchObject({
      code: 'BIZ-035',
    });
  });

  it('should show a transcript with its status, and say who may edit it', async () => {
    const done = row({
      transcriptStatus: 'DONE',
      transcriptText: 'نص',
      transcriptLanguage: 'ar-PS',
      transcriptSeconds: 42,
      transcribedAt: new Date('2026-12-27T09:00:00Z'),
    });
    await expect(setup({ note: done }).service.get('f1', 'v1')).resolves.toEqual({
      voiceNoteId: 'v1',
      status: 'DONE',
      text: 'نص',
      language: 'ar-PS',
      seconds: 42,
      errorCode: null,
      transcribedAt: '2026-12-27T09:00:00.000Z',
      editedAt: null,
      editedBy: null,
      canEdit: true,
    });
    await expect(
      setup({ note: done, userId: 'u2' }).service.get('f1', 'v1'),
    ).resolves.toMatchObject({ canEdit: false });
  });
});
