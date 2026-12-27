import { z } from 'zod';

/** `ai` queue: transcribe a voice note (MVP-196, D-298). */
export const TRANSCRIBE_VOICE_NOTE_JOB = 'transcribe-voice-note';

/** The usage feature: its plan flag `transcription`, its minutes `transcriptionMinutesMonthly` (D-297, D-298). */
export const TRANSCRIPTION_FEATURE = 'TRANSCRIPTION';

export const TranscriptionJobSchema = z.object({
  voiceNoteId: z.uuid(),
  language: z.enum(['AUTO', 'AR', 'EN']),
});
export type TranscriptionJob = z.infer<typeof TranscriptionJobSchema>;

/** A transcription still PENDING after this lost its job (an enqueue that failed after the commit): it may be asked again. */
export const STALE_TRANSCRIPTION_MS = 60 * 60 * 1000;
