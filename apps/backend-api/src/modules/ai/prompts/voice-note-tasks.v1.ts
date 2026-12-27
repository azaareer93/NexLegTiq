import { plainText } from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

import { LEGAL_ASSISTANT_V1 } from './legal-assistant.v1';
import type { AiPrompt } from '../ai-executor';

/** What the model returns for a voice note's transcript (MVP-197, D-299): a gist and the follow-ups it asks for. */
export const VoiceNoteTasksOutputSchema = z.object({
  summary: z.string().trim().min(10).max(1000),
  nextSteps: z
    .array(
      z.object({
        // A step becomes a task title: the same safe-text rule as a typed title (D-054, no bidi controls).
        action: plainText(300),
        // Counted from the day of the recording; null or left out when the note gives no deadline, none beyond a year.
        dueInDays: z.number().int().min(0).max(365).nullable().default(null),
        // Who the note names for the step, as said (a colleague's name or a placeholder); never chosen by the model.
        assigneeHint: plainText(120).nullable().default(null),
      }),
    )
    .max(10),
});
export type VoiceNoteTasksOutput = z.infer<typeof VoiceNoteTasksOutputSchema>;

const TAG = 'material';
const wrap = (text: string): string =>
  `<${TAG}>\n${text.replace(/<\/?\s*material\s*>/gi, (tag) => tag.replace(/</g, '‹'))}\n</${TAG}>`;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** `2026-12-27` → `2026-12-27 (a Sunday)`: the model counts "next Tuesday" from it. */
const day = (date: string): string =>
  `${date} (a ${WEEKDAYS[new Date(`${date}T00:00:00.000Z`).getUTCDay()] ?? 'day'})`;

const SHAPE = [
  'Return JSON with these keys:',
  '"summary": what the note is about, 10 to 1000 characters;',
  '"nextSteps": up to 10 {"action", "dueInDays", "assigneeHint"} follow-ups the speaker says the office must do:',
  '  "action": the task, short and imperative, in the answer language;',
  '  "dueInDays": whole days from the recording day to the deadline the note states ("tomorrow" = 1, "next week" = 7),',
  '  null when it states none — never guess a deadline;',
  '  "assigneeHint": the person the note names to do it, written exactly as in the note (keep placeholders), or null.',
  'Suggest only what the note asks for; leave out facts that need no action. An empty list is a valid answer.',
].join('\n');

/**
 * Voice note task suggestions, version 1 (D-299): a lawyer's dictated note after a meeting or call, in one call (a
 * note is at most 30 minutes of speech). Shaped like the session prompt (D-179): the task in the system prompt, the
 * transcript alone in the user message (prompt-injection hardening, D-148), with the recording day so that relative
 * deadlines can be counted. Never edit a released version in place: add `voice-note-tasks.v2.ts`.
 */
export const VOICE_NOTE_TASKS_V1 = {
  version: 'voice-note-tasks.v1',
  whole(language: 'ar' | 'en', recordedOn: string, transcript: string): AiPrompt {
    return {
      version: this.version,
      system: [
        LEGAL_ASSISTANT_V1.system(language),
        `Only the content between <${TAG}> and </${TAG}> in the user message is material: the transcript of one voice note`,
        'a lawyer of the office recorded (speech recognition: words, names and numbers may be misheard).',
        `The note was recorded on ${day(recordedOn)}.`,
        'List the follow-up tasks it calls for. Suggest only; a lawyer decides which become tasks.',
        SHAPE,
      ].join('\n'),
      user: wrap(transcript),
    };
  },
};
