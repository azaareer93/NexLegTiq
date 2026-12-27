import type { TranscriptStatus, VoiceNoteStatus } from '@nexlegtiq/shared-types';

import { STALE_TRANSCRIPTION_MS } from './transcription-job';

interface NoteState {
  readonly status: VoiceNoteStatus;
  readonly isConfidential: boolean;
  readonly transcriptStatus: TranscriptStatus;
  readonly updatedAt: Date;
}

/**
 * A transcription may be asked for (D-298): the note is scanned clean, not confidential (never sent, like Vision OCR,
 * D-142), and has no transcript — none yet, a failed one, or one still PENDING after an hour (its job was lost).
 */
export const mayTranscribe = (note: NoteState, now = Date.now()): boolean =>
  note.status === 'READY' &&
  !note.isConfidential &&
  (note.transcriptStatus === 'NONE' ||
    note.transcriptStatus === 'FAILED' ||
    (note.transcriptStatus === 'PENDING' &&
      now - note.updatedAt.getTime() > STALE_TRANSCRIPTION_MS));
