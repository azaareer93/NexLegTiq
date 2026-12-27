import { TRANSCRIPT_STATUSES, VOICE_NOTE_STATUSES } from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { FormBoolean } from './document.contract.js';

/** Audio containers a voice note may be (D-291); the API judges the bytes, and the name must match. */
export const VOICE_NOTE_EXTENSIONS = ['webm', 'ogg', 'm4a', 'mp3', 'wav'] as const;

/** The app stops a recording at 15 minutes; an uploaded file is limited by its size only (`MAX_UPLOAD_BYTES`). */
export const MAX_RECORDING_SECONDS = 15 * 60;

/**
 * The text fields of `POST /cases/:id/voice-notes` (multipart, before the `file` part, D-126). The duration is what the
 * browser measured, shown to people and never relied on; left out when it could not be read.
 */
export const UploadVoiceNoteFieldsSchema = z.object({
  isConfidential: FormBoolean.optional(),
  durationSeconds: z.coerce.number().int().min(1).max(86_400).optional(),
});
export type UploadVoiceNoteFields = z.infer<typeof UploadVoiceNoteFieldsSchema>;

/** A file's voice note; `canDelete` says whether the caller may delete it (its author, or OM/SL). Playable when READY. */
export const VoiceNoteSchema = z.object({
  id: z.uuid(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().min(0),
  durationSeconds: z.number().int().nullable(),
  status: z.enum(VOICE_NOTE_STATUSES),
  isConfidential: z.boolean(),
  transcriptStatus: z.enum(TRANSCRIPT_STATUSES),
  author: z.object({ id: z.uuid(), fullName: z.string() }),
  canDelete: z.boolean(),
  /** Its scan failed, or was lost (still SCANNING after an hour): it can be scanned again. */
  canRetry: z.boolean(),
  /** The code of the last failed transcription (D-298), else null. */
  transcriptErrorCode: z.string().nullable(),
  /**
   * The caller may ask for a transcript now (D-298): the office and its plan allow it, the caller may write on the file,
   * the note is scanned clean and not confidential, and it has no transcript (or its transcription failed or was lost).
   */
  canTranscribe: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type VoiceNote = z.infer<typeof VoiceNoteSchema>;

/** Languages a voice note may be transcribed in (D-298): AUTO lets the provider tell Arabic from English. */
export const TRANSCRIPTION_LANGUAGES = ['AUTO', 'AR', 'EN'] as const;
export type TranscriptionLanguage = (typeof TRANSCRIPTION_LANGUAGES)[number];

/** `POST /cases/:id/voice-notes/:noteId/transcript` (D-298): 202 with the job. */
export const TranscribeVoiceNoteRequestSchema = z.object({
  language: z.enum(TRANSCRIPTION_LANGUAGES).default('AUTO'),
});
export type TranscribeVoiceNoteRequest = z.infer<typeof TranscribeVoiceNoteRequestSchema>;

/** The longest transcript kept or written: about four hours of speech. */
export const MAX_TRANSCRIPT_CHARS = 200_000;

/** `PATCH /cases/:id/voice-notes/:noteId/transcript` (D-298): the text as its author, OM or SL corrected it. */
export const UpdateVoiceNoteTranscriptRequestSchema = z.object({
  text: z.string().max(MAX_TRANSCRIPT_CHARS),
});
export type UpdateVoiceNoteTranscriptRequest = z.infer<
  typeof UpdateVoiceNoteTranscriptRequestSchema
>;

/**
 * A voice note's transcript (D-298). `text`, `language` (the BCP-47 tag the provider detected) and `seconds` (the billed
 * length) once DONE; `editedBy`/`editedAt` once someone corrected it; `canEdit` for its author, OM or SL.
 */
export const VoiceNoteTranscriptSchema = z.object({
  voiceNoteId: z.uuid(),
  status: z.enum(TRANSCRIPT_STATUSES),
  text: z.string().nullable(),
  language: z.string().nullable(),
  seconds: z.number().int().min(0).nullable(),
  errorCode: z.string().nullable(),
  transcribedAt: z.iso.datetime().nullable(),
  editedAt: z.iso.datetime().nullable(),
  editedBy: z.object({ id: z.uuid(), fullName: z.string() }).nullable(),
  canEdit: z.boolean(),
});
export type VoiceNoteTranscript = z.infer<typeof VoiceNoteTranscriptSchema>;
