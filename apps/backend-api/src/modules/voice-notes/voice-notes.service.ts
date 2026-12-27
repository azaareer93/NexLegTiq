import { Injectable } from '@nestjs/common';
import { UploadVoiceNoteFieldsSchema } from '@nexlegtiq/shared-contracts';
import type { DownloadLink, VoiceNote } from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';

import { mayTranscribe } from './transcription/transcript-state';
import { TranscriptionAccess } from './transcription/transcription-access';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import {
  AppException,
  BusinessRuleException,
  PermissionDeniedException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { MAX_URL_TTL_SECONDS, StorageService } from '../../common/storage/storage.service';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { AfterCommit, ScopedTransaction } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';
import { SCAN_VOICE_NOTE_JOB } from '../documents/document-jobs';
import { sniffAudioType } from '../documents/upload/audio-type';
import { readUpload } from '../documents/upload/multipart';
import { UploadIntake } from '../documents/upload/upload-intake';
import { lockFile } from '../file-participants/file-lock';
import { CaseAccessService } from '../legal-files/case-access.service';
import { seesConfidentialNotes } from '../notes/confidential-notes';
import { TimelineService } from '../timeline/timeline.service';

const SELECT = {
  id: true,
  originalFilename: true,
  mimeType: true,
  sizeBytes: true,
  durationSeconds: true,
  status: true,
  isConfidential: true,
  transcriptStatus: true,
  transcriptErrorCode: true,
  storageKey: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { id: true, fullName: true } },
} satisfies Prisma.VoiceNoteSelect;
type Row = Prisma.VoiceNoteGetPayload<{ select: typeof SELECT }>;

/** At most this many voice notes of a file in one answer, newest first. */
const LIMIT = 200;

/** Longer than every attempt of a scan: a note still SCANNING after this lost its job (an enqueue that failed after the commit). */
const STALE_SCAN_MS = 60 * 60 * 1000;

/**
 * Voice notes of a file (MVP-195, D-291): audio recorded or uploaded in the office app, through the document upload's
 * pipeline (D-126: streamed to `{officeId}/{fileId}/{id}/…`, judged by its bytes, 50 MiB, the plan's quota, scanned
 * before anyone may play it). Visibility and write rights are the file notes' (D-154).
 */
@Injectable()
export class VoiceNotesService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly access: CaseAccessService,
    private readonly intake: UploadIntake,
    private readonly storage: StorageService,
    private readonly queues: QueueProducer,
    private readonly audit: AuditService,
    private readonly timeline: TimelineService,
    private readonly transcription: TranscriptionAccess,
  ) {}

  async list(fileId: string): Promise<VoiceNote[]> {
    await this.access.assertFileAccess(fileId, 'read');
    const [rows, transcribes] = await Promise.all([
      this.prisma.db.voiceNote.findMany({
        where: await this.visibleWhere(fileId),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LIMIT,
        select: SELECT,
      }),
      this.callerTranscribes(fileId),
    ]);
    return rows.map((row) => this.toVoiceNote(row, transcribes));
  }

  /**
   * Whether the caller may ask for transcripts on this file at all (D-298): the office, its plan and the deployment
   * allow it, and the caller may write on the file (an edit permission, the file not archived).
   */
  private async callerTranscribes(fileId: string): Promise<boolean> {
    const permissions = this.cls.get('permissions') ?? [];
    const writes = permissions.some((p) => p === 'edit:any:case' || p === 'edit:assigned:case');
    if (!writes || !permissions.includes('use:ai')) return false;
    const file = await this.prisma.db.legalFile.findFirst({
      where: { id: fileId },
      select: { status: true },
    });
    if (!file || file.status === 'ARCHIVED') return false;
    return this.transcription.available();
  }

  async create(fileId: string, req: Request): Promise<VoiceNote> {
    const { userId, officeId } = this.caller();
    const { fields, file } = await readUpload(req, UploadVoiceNoteFieldsSchema);
    const isConfidential = fields.isConfidential ?? false;
    await this.intake.beforeStoring(file, async () => {
      await this.access.assertFileAccess(fileId, 'contribute');
      // Only those who read confidential notes may make one, else they would hide it from themselves (D-154).
      if (isConfidential && !(await this.seesConfidential(fileId))) {
        throw new PermissionDeniedException();
      }
    });
    const id = uuidV7();
    const stored = await this.intake.store(file, fileId, id, sniffAudioType);
    try {
      const row = await this.uow.run(async (tx, afterCommit) => {
        await lockFile(tx, officeId, fileId);
        // Again under the lock: the author may have left the file while the audio was uploading.
        if (isConfidential && !(await this.seesConfidential(fileId, tx))) {
          throw new PermissionDeniedException();
        }
        const created = await tx.voiceNote.create({
          data: {
            id,
            officeId,
            fileId,
            authorId: userId,
            originalFilename: file.filename,
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            durationSeconds: fields.durationSeconds ?? null,
            checksumSha256: stored.checksumSha256,
            storageKey: stored.key,
            isConfidential,
          },
          select: SELECT,
        });
        await this.audit.log(tx, {
          entityType: 'VoiceNote',
          entityId: id,
          action: 'CREATE',
          newValues: {
            fileId,
            authorId: userId,
            isConfidential,
            mimeType: stored.mimeType,
            sizeBytes: stored.sizeBytes,
            checksumSha256: stored.checksumSha256,
          },
        });
        await this.recordEvent(tx, fileId, 'VOICE_NOTE_ADDED');
        this.enqueueScan(afterCommit, id, `scan-voice-${id}`);
        return created;
      });
      return this.toVoiceNote(row);
    } catch (error) {
      await this.intake.discard(stored.key);
      throw error;
    }
  }

  /**
   * A link that plays or downloads the audio, audited as DOWNLOAD; only once scanned clean. It lives 15 minutes, not the
   * documents' 5: a player keeps asking for parts of the audio while it plays.
   */
  async download(fileId: string, id: string): Promise<DownloadLink> {
    await this.access.assertFileAccess(fileId, 'read');
    const note = await this.find(this.prisma.db, fileId, id);
    if (note.status === 'QUARANTINED') {
      throw new AppException('STO-004', 'The voice note was quarantined');
    }
    if (note.status !== 'READY') {
      throw new BusinessRuleException('BIZ-015', 'The voice note is not scanned clean yet');
    }
    const downloadUrl = await this.storage.presignedGetUrl(note.storageKey, {
      expiresIn: MAX_URL_TTL_SECONDS,
      filename: note.originalFilename,
      contentType: note.mimeType,
    });
    await this.uow.run((tx) =>
      this.audit.log(tx, {
        entityType: 'VoiceNote',
        entityId: id,
        action: 'DOWNLOAD',
        newValues: { fileId },
      }),
    );
    return { downloadUrl, expiresIn: MAX_URL_TTL_SECONDS };
  }

  /**
   * Scans a voice note again when its scan failed or was lost (422 BIZ-016 otherwise): the audio was kept because it
   * cannot be recorded twice. A second job for the same note is harmless: a scan only decides a SCANNING one.
   */
  async retry(fileId: string, id: string): Promise<VoiceNote> {
    const { officeId } = this.caller();
    await this.access.assertFileAccess(fileId, 'contribute');
    return this.uow.run(async (tx, afterCommit) => {
      await lockFile(tx, officeId, fileId);
      const note = await this.find(tx, fileId, id);
      if (!mayRetry(note)) {
        throw new BusinessRuleException('BIZ-016', 'Only a failed scan can be retried');
      }
      const updated = await tx.voiceNote.update({
        where: { id },
        data: { status: 'SCANNING' },
        select: SELECT,
      });
      await this.audit.log(tx, {
        entityType: 'VoiceNote',
        entityId: id,
        action: 'UPDATE',
        oldValues: { status: note.status },
        newValues: { fileId, status: 'SCANNING', retried: true },
      });
      // A new job id: the failed job is kept under the first one.
      this.enqueueScan(afterCommit, id, `scan-voice-${id}-retry-${Date.now()}`);
      return this.toVoiceNote(updated);
    });
  }

  /** Its author, or OM/SL who can see it; the row and its audio go for good. */
  async remove(fileId: string, id: string): Promise<void> {
    const { officeId } = this.caller();
    await this.access.assertFileAccess(fileId, 'contribute');
    await this.uow.run(async (tx, afterCommit) => {
      await lockFile(tx, officeId, fileId);
      const note = await this.find(tx, fileId, id);
      if (!this.mayDelete(note)) throw new PermissionDeniedException();
      await tx.voiceNote.delete({ where: { id } });
      await this.audit.log(tx, {
        entityType: 'VoiceNote',
        entityId: id,
        action: 'DELETE',
        oldValues: { fileId, authorId: note.author.id, isConfidential: note.isConfidential },
      });
      await this.recordEvent(tx, fileId, 'VOICE_NOTE_DELETED');
      afterCommit(
        () => this.storage.delete(note.storageKey),
        `delete the object of voice note ${id}`,
      );
    });
  }

  /** Every reader of the file sees the event, so it says nothing of the note itself (which may be confidential). */
  private recordEvent(
    tx: ScopedTransaction,
    fileId: string,
    eventType: 'VOICE_NOTE_ADDED' | 'VOICE_NOTE_DELETED',
  ): Promise<void> {
    return this.timeline.record(tx, { fileId, eventType, sourceType: 'VoiceNote' });
  }

  private enqueueScan(afterCommit: AfterCommit, voiceNoteId: string, jobId: string): void {
    afterCommit(
      () => this.queues.enqueue(QUEUE.OCR, SCAN_VOICE_NOTE_JOB, { voiceNoteId }, { jobId }),
      `enqueue the scan of voice note ${voiceNoteId}`,
    );
  }

  private seesConfidential(
    fileId: string,
    db: Pick<ScopedTransaction, 'legalFile'> = this.prisma.db,
  ): Promise<boolean> {
    return seesConfidentialNotes(db, this.caller(), fileId);
  }

  private async visibleWhere(fileId: string): Promise<Prisma.VoiceNoteWhereInput> {
    return (await this.seesConfidential(fileId)) ? { fileId } : { fileId, isConfidential: false };
  }

  /** A voice note of the file the caller may see; 404 otherwise. */
  private async find(
    db: Pick<ScopedTransaction, 'voiceNote'>,
    fileId: string,
    id: string,
  ): Promise<Row> {
    const row = await db.voiceNote.findFirst({
      where: { id, ...(await this.visibleWhere(fileId)) },
      select: SELECT,
    });
    if (!row) throw new ResourceNotFoundException();
    return row;
  }

  private mayDelete(row: Row): boolean {
    const { userId, role } = this.caller();
    return row.author.id === userId || role === 'OFFICE_MANAGER' || role === 'SENIOR_LAWYER';
  }

  private toVoiceNote(row: Row, transcribes = false): VoiceNote {
    const {
      originalFilename,
      storageKey: _key,
      sizeBytes,
      createdAt,
      updatedAt: _at,
      ...rest
    } = row;
    return {
      ...rest,
      filename: originalFilename,
      sizeBytes: Number(sizeBytes),
      canDelete: this.mayDelete(row),
      canRetry: mayRetry(row),
      canTranscribe: transcribes && mayTranscribe(row),
      createdAt: createdAt.toISOString(),
    };
  }

  private caller() {
    const userId = this.cls.get('userId');
    const role = this.cls.get('role');
    const officeId = this.cls.get('officeId');
    if (!userId || !role || !officeId) throw new Error('No office caller in the request context');
    return { userId, role, officeId };
  }
}

const mayRetry = ({ status, updatedAt }: Row): boolean =>
  status === 'FAILED' ||
  (status === 'SCANNING' && Date.now() - updatedAt.getTime() > STALE_SCAN_MS);
