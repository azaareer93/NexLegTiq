import { Injectable } from '@nestjs/common';
import type {
  AiJobAccepted,
  TranscribeVoiceNoteRequest,
  UpdateVoiceNoteTranscriptRequest,
  VoiceNoteTranscript,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { mayTranscribe } from './transcript-state';
import { TranscriptionAccess } from './transcription-access';
import { TRANSCRIBE_VOICE_NOTE_JOB, TRANSCRIPTION_FEATURE } from './transcription-job';
import { AuditService } from '../../../common/audit/audit.service';
import type { RequestContext } from '../../../common/context/request-context';
import {
  AppException,
  BusinessRuleException,
  PermissionDeniedException,
  ResourceNotFoundException,
} from '../../../common/errors/app.exception';
import { PrismaService } from '../../../database/prisma.service';
import { UnitOfWork } from '../../../database/unit-of-work';
import type { Prisma } from '../../../generated/prisma/client';
import { AiJobs } from '../../ai/ai-jobs';
import { CaseAccessService } from '../../legal-files/case-access.service';
import { seesConfidentialNotes } from '../../notes/confidential-notes';

const SELECT = {
  id: true,
  status: true,
  isConfidential: true,
  transcriptStatus: true,
  transcriptText: true,
  transcriptLanguage: true,
  transcriptSeconds: true,
  transcriptErrorCode: true,
  transcriptJobId: true,
  transcribedAt: true,
  transcriptEditedAt: true,
  transcriptEditedBy: { select: { id: true, fullName: true } },
  updatedAt: true,
  authorId: true,
} satisfies Prisma.VoiceNoteSelect;
type Row = Prisma.VoiceNoteGetPayload<{ select: typeof SELECT }>;

/**
 * Transcripts of voice notes (MVP-196, D-298). Asking queues `transcribe-voice-note` on the `ai` queue (202 with the
 * job; the same note asked again while it runs gets that job), audited; reading follows the note's own visibility
 * (D-291); the author, OM or SL may correct the text, audited without it (lengths only, as notes keep no text in the
 * audit log either).
 */
@Injectable()
export class VoiceNoteTranscriptsService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly files: CaseAccessService,
    private readonly transcription: TranscriptionAccess,
    private readonly jobs: AiJobs,
    private readonly audit: AuditService,
  ) {}

  async request(
    fileId: string,
    noteId: string,
    { language }: TranscribeVoiceNoteRequest,
  ): Promise<AiJobAccepted> {
    // The route needs a right to write on files; asking an AI provider needs `use:ai` too (as every AI request).
    if (!(this.cls.get('permissions') ?? []).includes('use:ai'))
      throw new PermissionDeniedException();
    await this.files.assertFileAccess(fileId, 'contribute');
    const note = await this.find(fileId, noteId);
    if (note.isConfidential) {
      throw new BusinessRuleException('BIZ-036', 'Confidential voice notes are never transcribed');
    }
    if (note.status === 'QUARANTINED') {
      throw new AppException('STO-004', 'The voice note was quarantined');
    }
    if (note.status !== 'READY') {
      throw new BusinessRuleException('BIZ-015', 'The voice note is not scanned clean yet');
    }
    const running = await this.running(note);
    if (running) return running;
    if (!mayTranscribe(note)) {
      throw new BusinessRuleException('BIZ-035', 'The voice note already has a transcript');
    }
    await this.transcription.assertEnabled();
    return this.jobs.enqueue({
      type: TRANSCRIBE_VOICE_NOTE_JOB,
      feature: TRANSCRIPTION_FEATURE,
      speech: true,
      fields: { voiceNoteId: noteId, language },
      // In the job row's transaction: only one request wins a note (a racing one rolls back with BIZ-035).
      onCreate: async (tx, jobId) => {
        const { count } = await tx.voiceNote.updateMany({
          where: {
            id: noteId,
            transcriptStatus: note.transcriptStatus,
            updatedAt: note.updatedAt,
          },
          data: { transcriptStatus: 'PENDING', transcriptJobId: jobId, transcriptErrorCode: null },
        });
        if (count === 0) {
          throw new BusinessRuleException('BIZ-035', 'The voice note is already being transcribed');
        }
        await this.audit.log(tx, {
          entityType: 'VoiceNote',
          entityId: noteId,
          action: 'UPDATE',
          oldValues: { transcriptStatus: note.transcriptStatus },
          newValues: { fileId, transcriptStatus: 'PENDING', language, aiJobId: jobId },
        });
      },
    });
  }

  async get(fileId: string, noteId: string): Promise<VoiceNoteTranscript> {
    await this.files.assertFileAccess(fileId, 'read');
    return this.present(await this.find(fileId, noteId));
  }

  async update(
    fileId: string,
    noteId: string,
    { text }: UpdateVoiceNoteTranscriptRequest,
  ): Promise<VoiceNoteTranscript> {
    await this.files.assertFileAccess(fileId, 'contribute');
    const note = await this.find(fileId, noteId);
    if (!this.mayEdit(note)) throw new PermissionDeniedException();
    if (note.transcriptStatus !== 'DONE') {
      throw new BusinessRuleException('BIZ-035', 'The voice note has no transcript to edit');
    }
    const { userId } = this.caller();
    const updated = await this.uow.run(async (tx) => {
      const { count } = await tx.voiceNote.updateMany({
        where: { id: noteId, transcriptStatus: 'DONE' },
        data: {
          transcriptText: text,
          transcriptEditedAt: new Date(),
          transcriptEditedById: userId,
        },
      });
      if (count === 0) {
        throw new BusinessRuleException('BIZ-035', 'The voice note has no transcript to edit');
      }
      await this.audit.log(tx, {
        entityType: 'VoiceNote',
        entityId: noteId,
        action: 'UPDATE',
        oldValues: { transcriptLength: note.transcriptText?.length ?? 0 },
        newValues: { fileId, transcriptLength: text.length, transcriptEdited: true },
      });
      return tx.voiceNote.findFirstOrThrow({ where: { id: noteId }, select: SELECT });
    });
    return this.present(updated);
  }

  /** A transcription still running for this note (not lost): its job, joined instead of paid for twice. */
  private async running(note: Row): Promise<AiJobAccepted | null> {
    if (note.transcriptStatus !== 'PENDING' || !note.transcriptJobId || mayTranscribe(note)) {
      return null;
    }
    const job = await this.prisma.db.aiJob.findFirst({
      where: { id: note.transcriptJobId, status: { in: ['QUEUED', 'RUNNING'] } },
      select: { id: true, status: true },
    });
    return job && { jobId: job.id, status: job.status };
  }

  /** A voice note of the file the caller may see (confidential ones for OM and the file's people, D-291); 404 otherwise. */
  private async find(fileId: string, id: string): Promise<Row> {
    const sees = await seesConfidentialNotes(this.prisma.db, this.caller(), fileId);
    const row = await this.prisma.db.voiceNote.findFirst({
      where: sees ? { id, fileId } : { id, fileId, isConfidential: false },
      select: SELECT,
    });
    if (!row) throw new ResourceNotFoundException();
    return row;
  }

  private mayEdit(row: Row): boolean {
    const { userId, role } = this.caller();
    return row.authorId === userId || role === 'OFFICE_MANAGER' || role === 'SENIOR_LAWYER';
  }

  private present(row: Row): VoiceNoteTranscript {
    return {
      voiceNoteId: row.id,
      status: row.transcriptStatus,
      text: row.transcriptText,
      language: row.transcriptLanguage,
      seconds: row.transcriptSeconds,
      errorCode: row.transcriptErrorCode,
      transcribedAt: row.transcribedAt?.toISOString() ?? null,
      editedAt: row.transcriptEditedAt?.toISOString() ?? null,
      editedBy: row.transcriptEditedBy,
      canEdit: row.transcriptStatus === 'DONE' && this.mayEdit(row),
    };
  }

  private caller() {
    const userId = this.cls.get('userId');
    const role = this.cls.get('role');
    if (!userId || !role) throw new Error('No office caller in the request context');
    return { userId, role };
  }
}
