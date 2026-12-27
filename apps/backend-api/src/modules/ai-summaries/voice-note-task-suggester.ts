import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';

import { fileRedactionContext } from './redaction-context';
import { SUGGEST_VOICE_NOTE_TASKS_JOB } from './summary-job';
import { ProductAnalytics } from '../../common/analytics/product-analytics';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { AiExecutor, BaseAiService } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import type { AiJobContext } from '../ai/ai-job-registry';
import { VOICE_NOTE_TASKS_V1, VoiceNoteTasksOutputSchema } from '../ai/prompts/voice-note-tasks.v1';
import { todayIn } from '../legal-files/cases.service';

/** The usage feature: counted against the office's shared AI quota, as the other summaries (D-299). */
export const VOICE_NOTE_TASKS_FEATURE = 'voice-note-tasks';

export const SuggestVoiceNoteTasksFieldsSchema = z.object({
  voiceNoteId: z.uuid(),
  language: z.enum(['AR', 'EN']),
  force: z.boolean().optional(),
});

/**
 * Suggests the follow-up tasks of a voice note from its transcript (MVP-197, D-299) in one call and stores them as an
 * `AiSummary` of source VOICE_NOTE (the gist in `summary`, the steps in `nextSteps`). Suggestions are current while
 * newer than the note's last change; a job finding current ones (a racing job, a retry) reuses them. The transcript
 * goes to the provider redacted like any file text (D-131); a confidential note never goes (BIZ-036). Nothing becomes
 * a task here.
 */
@Injectable()
export class VoiceNoteTaskSuggester extends BaseAiService implements OnModuleInit {
  constructor(
    executor: AiExecutor,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly registry: AiJobRegistry,
    private readonly cls: ClsService<RequestContext>,
    private readonly analytics: ProductAnalytics,
  ) {
    super(executor);
  }

  onModuleInit(): void {
    this.registry.register(SUGGEST_VOICE_NOTE_TASKS_JOB, (data, context) =>
      this.run(data, context),
    );
  }

  async run(
    data: Record<string, unknown>,
    context: AiJobContext,
  ): Promise<Record<string, unknown>> {
    const { voiceNoteId, language, force } = SuggestVoiceNoteTasksFieldsSchema.parse(data);
    const note = await this.note(voiceNoteId);
    const existing = await this.prisma.db.aiSummary.findFirst({
      where: {
        sourceType: 'VOICE_NOTE',
        sourceId: voiceNoteId,
        language,
        promptVersion: VOICE_NOTE_TASKS_V1.version,
        ...(force ? { aiJobId: context.aiJobId } : { createdAt: { gte: note.updatedAt } }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    if (existing) return { summaryId: existing.id };
    const transcript = transcriptOf(note);
    const { timezone } = await this.prisma.db.office.findFirstOrThrow({
      select: { timezone: true },
    });
    const { value, provider, model, promptVersion } = await this.execute({
      feature: VOICE_NOTE_TASKS_FEATURE,
      redactionContext: await fileRedactionContext(this.prisma.db, note.fileId),
      userId: context.userId,
      signal: context.signal,
      prompt: VOICE_NOTE_TASKS_V1.whole(
        language === 'EN' ? 'en' : 'ar',
        todayIn(timezone, note.createdAt),
        transcript,
      ),
      schema: VoiceNoteTasksOutputSchema,
    });
    const summaryId = await this.uow.run(async (tx, afterCommit) => {
      // Corrected while the model read it: suggestions from older text are not stored (the next request asks again).
      const now = await tx.voiceNote.findFirst({
        where: { id: voiceNoteId },
        select: { updatedAt: true },
      });
      if (now?.updatedAt.getTime() !== note.updatedAt.getTime()) return null;
      // A note's rows have no version (null never collides in the unique key); the count only orders them.
      const regeneration = await tx.aiSummary.count({
        where: { sourceType: 'VOICE_NOTE', sourceId: voiceNoteId, language, promptVersion },
      });
      const row = await tx.aiSummary.create({
        data: {
          officeId: this.officeId(),
          sourceType: 'VOICE_NOTE',
          sourceId: voiceNoteId,
          fileId: note.fileId,
          versionNumber: null,
          language,
          summary: value.summary,
          nextSteps: value.nextSteps,
          provider,
          model,
          promptVersion,
          regeneration,
          aiJobId: context.aiJobId,
          createdById: context.userId,
        },
        select: { id: true },
      });
      afterCommit(() => this.analytics.track('AI_SUMMARY_GENERATED', {}), 'product analytics');
      return row.id;
    });
    return summaryId ? { summaryId } : { superseded: 1 };
  }

  /** The note, never a confidential one (BIZ-036: the provider never reads it). */
  private async note(id: string) {
    const note = await this.prisma.db.voiceNote.findFirst({
      where: { id },
      select: {
        id: true,
        fileId: true,
        isConfidential: true,
        transcriptStatus: true,
        transcriptText: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!note) throw new ResourceNotFoundException();
    if (note.isConfidential) {
      throw new BusinessRuleException('BIZ-036', 'Confidential voice notes are never sent to AI');
    }
    return note;
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of a voice note suggestion');
    return officeId;
  }
}

/** The finished transcript's text, else BIZ-020 (still running, failed, or nothing heard). */
function transcriptOf(note: { transcriptStatus: string; transcriptText: string | null }): string {
  const text = note.transcriptStatus === 'DONE' ? note.transcriptText?.trim() : undefined;
  if (!text) throw new BusinessRuleException('BIZ-020', 'The voice note has no transcript to read');
  return text;
}
