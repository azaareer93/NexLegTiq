import { Injectable } from '@nestjs/common';
import type {
  AiJobAccepted,
  AiSummary,
  CreateTasksFromSummaryRequest,
  Task,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';

import { dueOf, present, SUMMARY_SELECT } from './session-summaries.service';
import { SUGGEST_VOICE_NOTE_TASKS_JOB } from './summary-job';
import type { ClientInfo } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
  ValidationException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { AiJobs } from '../ai/ai-jobs';
import { VOICE_NOTE_TASKS_V1 } from '../ai/prompts/voice-note-tasks.v1';
import { CaseAccessService } from '../legal-files/case-access.service';
import { todayIn } from '../legal-files/cases.service';
import { seesConfidentialNotes } from '../notes/confidential-notes';
import { TasksService } from '../tasks/tasks.service';

const StepsSchema = z.array(
  z.object({ action: z.string(), dueInDays: z.number().int().nullable() }),
);

// The note's last change is in the key: a request after a transcript correction never joins a job reading the old text.
const dedupeKey = (noteId: string, language: string, updatedAt: Date) =>
  `summary:voice-note:${noteId}:${language}:${updatedAt.getTime()}`;

const NOTE = {
  id: true,
  fileId: true,
  isConfidential: true,
  transcriptStatus: true,
  transcriptText: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Tasks suggested from a voice note's transcript (MVP-197, D-299), the session flow of D-179 on another source: the
 * suggestions are an `AiSummary` of source VOICE_NOTE, current while newer than the note's last change (a transcript
 * correction makes them stale); the steps the user picks, possibly retitled, dated or assigned, become tasks. A note is
 * seen as its own list shows it (D-291): its file's scope, confidential ones for the OM and the file's people (404
 * otherwise); a confidential note is never sent to a provider (BIZ-036, as transcription).
 */
@Injectable()
export class VoiceNoteSuggestionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: CaseAccessService,
    private readonly jobs: AiJobs,
    private readonly tasks: TasksService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async request(
    noteId: string,
    language: 'AR' | 'EN',
    force: boolean,
  ): Promise<{ status: 200; summary: AiSummary } | { status: 202; accepted: AiJobAccepted }> {
    const note = await this.readable(noteId);
    if (note.isConfidential) {
      throw new BusinessRuleException('BIZ-036', 'Confidential voice notes are never sent to AI');
    }
    if (note.transcriptStatus !== 'DONE' || !note.transcriptText?.trim()) {
      throw new BusinessRuleException('BIZ-020', 'The voice note has no transcript to read');
    }
    const [stored] = force ? [] : await this.current(note, language);
    if (stored) return { status: 200, summary: present(stored) };
    const accepted = await this.jobs.enqueue({
      type: SUGGEST_VOICE_NOTE_TASKS_JOB,
      sourceType: 'VOICE_NOTE',
      sourceId: noteId,
      fields: { voiceNoteId: noteId, language, ...(force ? { force } : {}) },
      dedupeKey: dedupeKey(noteId, language, note.updatedAt),
    });
    return { status: 202, accepted };
  }

  /** The newest current suggestions per language. */
  async list(noteId: string): Promise<AiSummary[]> {
    const note = await this.readable(noteId);
    return (await this.current(note)).map(present);
  }

  /**
   * Tasks from the suggestions the user picked (D-299, as D-179): one transaction, each `AI_NEXT_STEP` with the summary
   * as its source and on the note's file. Due date: the one given (null: none), else the recording day (office zone)
   * plus the step's `dueInDays`, else none. The assignee is only ever the one the user sent: the model's hint never
   * assigns anyone.
   */
  async createTasks(
    summaryId: string,
    { selected }: CreateTasksFromSummaryRequest,
    client: ClientInfo,
  ): Promise<Task[]> {
    const summary = await this.prisma.db.aiSummary.findFirst({
      where: { id: summaryId, sourceType: 'VOICE_NOTE' },
      select: { sourceId: true, fileId: true, nextSteps: true },
    });
    if (!summary) throw new ResourceNotFoundException();
    const note = await this.readable(summary.sourceId);
    const steps = StepsSchema.parse(summary.nextSteps);
    const missing = selected.findIndex(({ index }) => index >= steps.length);
    if (missing >= 0) {
      throw new ValidationException([
        { field: `selected.${missing}.index`, message: 'validation.nextStep' },
      ]);
    }
    const { timezone } = await this.prisma.db.office.findFirstOrThrow({
      select: { timezone: true },
    });
    const recordedOn = todayIn(timezone, note.createdAt);
    const ids = await this.tasks.createAll(
      selected.map(({ index, title, dueDate, assigneeId }) => {
        const step = steps[index] as (typeof steps)[number];
        const due = dueOf(dueDate, step.dueInDays, recordedOn);
        return {
          title: title ?? step.action.slice(0, 300),
          fileId: summary.fileId,
          priority: 'MEDIUM' as const,
          ...(due ? { dueDate: due } : {}),
          ...(assigneeId ? { assignedToId: assigneeId } : {}),
        };
      }),
      client,
      { type: 'AI_NEXT_STEP', id: summaryId },
    );
    return this.tasks.getCreated(ids);
  }

  /** A note on a file in the caller's scope; a confidential one only for those who see confidential notes (D-291). */
  private async readable(id: string) {
    const note = await this.prisma.db.voiceNote.findFirst({
      where: { AND: [{ id }, { file: { is: this.files.visibleWhere() } }] },
      select: NOTE,
    });
    if (!note) throw new ResourceNotFoundException();
    if (
      note.isConfidential &&
      !(await seesConfidentialNotes(this.prisma.db, this.caller(), note.fileId))
    ) {
      throw new ResourceNotFoundException();
    }
    return note;
  }

  private current({ id, updatedAt }: { id: string; updatedAt: Date }, language?: 'AR' | 'EN') {
    return this.prisma.db.aiSummary.findMany({
      where: {
        sourceType: 'VOICE_NOTE',
        sourceId: id,
        promptVersion: VOICE_NOTE_TASKS_V1.version,
        // Written after the note's last change: a corrected transcript makes older suggestions stale.
        createdAt: { gte: updatedAt },
        ...(language ? { language } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['language'],
      take: language ? 1 : 2,
      select: SUMMARY_SELECT,
    });
  }

  private caller() {
    const userId = this.cls.get('userId');
    const role = this.cls.get('role');
    if (!userId || !role) throw new Error('No office caller in the request context');
    return { userId, role };
  }
}
