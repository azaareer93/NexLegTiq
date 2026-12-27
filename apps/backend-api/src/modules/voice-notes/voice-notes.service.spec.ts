import type { Request } from 'express';
import type { ClsService } from 'nestjs-cls';

import type { TranscriptionAccess } from './transcription/transcription-access';
import { VoiceNotesService } from './voice-notes.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import type { QueueProducer } from '../../common/queue/queue-producer';
import type { StorageService } from '../../common/storage/storage.service';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import { sniffAudioType } from '../documents/upload/audio-type';
import { readUpload } from '../documents/upload/multipart';
import type { UploadIntake } from '../documents/upload/upload-intake';
import type { CaseAccessService } from '../legal-files/case-access.service';
import type { TimelineService } from '../timeline/timeline.service';

jest.mock('../documents/upload/multipart', () => ({ readUpload: jest.fn() }));

const row = (extra: object = {}) => ({
  id: 'v1',
  originalFilename: 'note.webm',
  mimeType: 'audio/webm',
  sizeBytes: 10n,
  durationSeconds: 5,
  status: 'READY',
  isConfidential: false,
  transcriptStatus: 'NONE',
  transcriptErrorCode: null,
  storageKey: 'o1/f1/v1/x.webm',
  createdAt: new Date('2026-12-23T10:00:00Z'),
  updatedAt: new Date(),
  author: { id: 'u1', fullName: 'Sami' },
  ...extra,
});

function setup({
  role = 'LAWYER',
  userId = 'u1',
  assigned = 1,
  note = row() as object | null,
  fields = {} as object,
  permissions = undefined as readonly string[] | undefined,
} = {}) {
  const voiceNote = {
    findMany: jest.fn().mockResolvedValue(note ? [note] : []),
    findFirst: jest.fn().mockResolvedValue(note),
    create: jest.fn().mockResolvedValue(row({ status: 'SCANNING' })),
    update: jest.fn().mockResolvedValue(row({ status: 'SCANNING' })),
    delete: jest.fn(),
  };
  const db = {
    voiceNote,
    legalFile: {
      count: jest.fn().mockResolvedValue(assigned),
      findFirst: jest.fn().mockResolvedValue({ status: 'OPEN' }),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'OPEN', deleted: false }]),
  };
  const uow = {
    run: async (work: (tx: typeof db, after: (task: () => unknown) => void) => unknown) => {
      const after: (() => unknown)[] = [];
      const result = await work(db, (task) => after.push(task));
      for (const task of after) await task();
      return result;
    },
  };
  const intake = {
    beforeStoring: jest.fn((_file: unknown, checks: () => Promise<unknown>) => checks()),
    store: jest.fn().mockResolvedValue({
      key: 'o1/f1/v1/x.webm',
      mimeType: 'audio/webm',
      sizeBytes: 10,
      checksumSha256: 'a'.repeat(64),
    }),
    discard: jest.fn(),
  };
  const storage = {
    presignedGetUrl: jest.fn().mockResolvedValue('https://s3/x'),
    delete: jest.fn(),
  };
  const queues = { enqueue: jest.fn() };
  const audit = { log: jest.fn() };
  const timeline = { record: jest.fn() };
  const context: Partial<Record<keyof RequestContext, unknown>> = {
    officeId: 'o1',
    role,
    userId,
    permissions,
  };
  const transcription = { available: jest.fn().mockResolvedValue(true) };
  jest.mocked(readUpload).mockResolvedValue({ fields, file: { filename: 'note.webm' } } as never);
  const service = new VoiceNotesService(
    { get: (key: keyof RequestContext) => context[key] } as unknown as ClsService<RequestContext>,
    { db } as unknown as PrismaService,
    uow as unknown as UnitOfWork,
    { assertFileAccess: jest.fn() } as unknown as CaseAccessService,
    intake as unknown as UploadIntake,
    storage as unknown as StorageService,
    queues as unknown as QueueProducer,
    audit as unknown as AuditService,
    timeline as unknown as TimelineService,
    transcription as unknown as TranscriptionAccess,
  );
  return { service, db, voiceNote, intake, storage, queues, audit, timeline, transcription };
}
const req = {} as Request;

describe('VoiceNotesService (D-291)', () => {
  it('should hide confidential voice notes from people who are not on the file', async () => {
    const off = setup({ role: 'SENIOR_LAWYER', userId: 'sl', assigned: 0 });
    expect((await off.service.list('f1'))[0]).toMatchObject({ canDelete: true, sizeBytes: 10 });
    expect(off.voiceNote.findMany.mock.calls[0]?.[0].where).toEqual({
      fileId: 'f1',
      isConfidential: false,
    });
    const manager = setup({ role: 'OFFICE_MANAGER', userId: 'om', assigned: 0 });
    await manager.service.list('f1');
    expect(manager.voiceNote.findMany.mock.calls[0]?.[0].where).toEqual({ fileId: 'f1' });
    // The storage key never leaves the API.
    expect(JSON.stringify(await manager.service.list('f1'))).not.toContain('o1/f1');
  });

  it('should store the audio, audit it, tell the timeline and queue its scan', async () => {
    const { service, intake, queues, audit, timeline, voiceNote } = setup({
      fields: { isConfidential: true, durationSeconds: 5 },
    });
    await expect(service.create('f1', req)).resolves.toMatchObject({ status: 'SCANNING' });
    expect(intake.store).toHaveBeenCalledWith(
      expect.anything(),
      'f1',
      expect.any(String),
      sniffAudioType,
    );
    expect(voiceNote.create.mock.calls[0]?.[0].data).toMatchObject({
      isConfidential: true,
      durationSeconds: 5,
      authorId: 'u1',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entityType: 'VoiceNote', action: 'CREATE' }),
    );
    expect(timeline.record).toHaveBeenCalledWith(expect.anything(), {
      fileId: 'f1',
      eventType: 'VOICE_NOTE_ADDED',
      sourceType: 'VoiceNote',
    });
    expect(queues.enqueue).toHaveBeenCalledWith(
      'ocr',
      'scan-voice-note',
      { voiceNoteId: expect.any(String) },
      { jobId: expect.stringMatching(/^scan-voice-/) },
    );
  });

  it('should refuse a confidential note by someone off the file before storing it', async () => {
    const { service, intake } = setup({ assigned: 0, fields: { isConfidential: true } });
    await expect(service.create('f1', req)).rejects.toMatchObject({ code: 'AUTH-100' });
    expect(intake.store).not.toHaveBeenCalled();
  });

  it('should delete the stored audio when its record cannot be written', async () => {
    const { service, intake, voiceNote, queues } = setup();
    voiceNote.create.mockRejectedValue(new Error('db'));
    await expect(service.create('f1', req)).rejects.toThrow('db');
    expect(intake.discard).toHaveBeenCalledWith('o1/f1/v1/x.webm');
    expect(queues.enqueue).not.toHaveBeenCalled();
  });

  it('should give a link only to a scanned voice note, audited', async () => {
    const { service, storage, audit } = setup();
    await expect(service.download('f1', 'v1')).resolves.toEqual({
      downloadUrl: 'https://s3/x',
      expiresIn: 900,
    });
    expect(storage.presignedGetUrl).toHaveBeenCalledWith('o1/f1/v1/x.webm', {
      expiresIn: 900,
      filename: 'note.webm',
      contentType: 'audio/webm',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'DOWNLOAD', entityId: 'v1' }),
    );
    for (const [status, code] of [
      ['SCANNING', 'BIZ-015'],
      ['FAILED', 'BIZ-015'],
      ['QUARANTINED', 'STO-004'],
    ]) {
      const blocked = setup({ note: row({ status }) });
      await expect(blocked.service.download('f1', 'v1')).rejects.toMatchObject({ code });
      expect(blocked.storage.presignedGetUrl).not.toHaveBeenCalled();
    }
    await expect(setup({ note: null }).service.download('f1', 'v1')).rejects.toMatchObject({
      code: 'RES-001',
    });
  });

  it('should scan again a note whose scan was lost, not one still being scanned', async () => {
    const age = (minutes: number) =>
      row({ status: 'SCANNING', updatedAt: new Date(Date.now() - minutes * 60_000) });
    const lost = setup({ note: age(61) });
    expect((await lost.service.list('f1'))[0]?.canRetry).toBe(true);
    await lost.service.retry('f1', 'v1');
    expect(lost.queues.enqueue).toHaveBeenCalledTimes(1);
    const running = setup({ note: age(59) });
    expect((await running.service.list('f1'))[0]?.canRetry).toBe(false);
    await expect(running.service.retry('f1', 'v1')).rejects.toMatchObject({ code: 'BIZ-016' });
  });

  it('should scan again only what failed', async () => {
    const { service, queues } = setup({ note: row({ status: 'FAILED' }) });
    await expect(service.retry('f1', 'v1')).resolves.toMatchObject({ status: 'SCANNING' });
    expect(queues.enqueue.mock.calls[0]?.[3]).toEqual({
      jobId: expect.stringMatching(/^scan-voice-v1-retry-\d+$/),
    });
    await expect(setup().service.retry('f1', 'v1')).rejects.toMatchObject({ code: 'BIZ-016' });
  });

  it('should let the author, OM and SL delete it with its audio, and nobody else', async () => {
    for (const [role, userId] of [
      ['LAWYER', 'u1'],
      ['OFFICE_MANAGER', 'om'],
      ['SENIOR_LAWYER', 'sl'],
    ] as const) {
      const { service, voiceNote, storage, timeline } = setup({ role, userId });
      await service.remove('f1', 'v1');
      expect(voiceNote.delete).toHaveBeenCalledWith({ where: { id: 'v1' } });
      expect(storage.delete).toHaveBeenCalledWith('o1/f1/v1/x.webm');
      expect(timeline.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ eventType: 'VOICE_NOTE_DELETED' }),
      );
    }
    const other = setup({ role: 'LAWYER', userId: 'u2' });
    await expect(other.service.remove('f1', 'v1')).rejects.toMatchObject({ code: 'AUTH-100' });
    expect(other.voiceNote.delete).not.toHaveBeenCalled();
  });

  it('should offer a transcript only where the office, the caller and the note allow it (D-298)', async () => {
    const writer = ['view:all:cases', 'edit:any:case', 'use:ai'] as const;
    const yes = setup({ permissions: writer });
    expect((await yes.service.list('f1'))[0]).toMatchObject({
      canTranscribe: true,
      transcriptErrorCode: null,
    });
    // The office or plan has it off, the caller may not write or use AI, the file is archived.
    const none = (): void => undefined;
    const cases: [Parameters<typeof setup>[0], (s: ReturnType<typeof setup>) => void][] = [
      [{ permissions: writer }, (s) => s.transcription.available.mockResolvedValue(false)],
      [{ permissions: ['view:all:cases', 'use:ai'] }, none],
      [{ permissions: ['view:all:cases', 'edit:any:case'] }, none],
      [
        { permissions: writer },
        (s) => s.db.legalFile.findFirst.mockResolvedValue({ status: 'ARCHIVED' }),
      ],
    ];
    for (const [options, tweak] of cases) {
      const off = setup(options);
      tweak(off);
      expect((await off.service.list('f1'))[0]?.canTranscribe).toBe(false);
    }
    // The note: not scanned clean, confidential, already transcribed or running; a failed or lost one may be asked again.
    const old = new Date(Date.now() - 61 * 60_000);
    for (const [extra, expected] of [
      [{ status: 'SCANNING' }, false],
      [{ isConfidential: true }, false],
      [{ transcriptStatus: 'DONE' }, false],
      [{ transcriptStatus: 'PENDING' }, false],
      [{ transcriptStatus: 'PENDING', updatedAt: old }, true],
      [{ transcriptStatus: 'FAILED', transcriptErrorCode: 'AI-001' }, true],
    ] as const) {
      const note = setup({ permissions: writer, note: row(extra) });
      expect((await note.service.list('f1'))[0]?.canTranscribe).toBe(expected);
    }
  });
});
