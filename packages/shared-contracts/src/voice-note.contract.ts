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
  createdAt: z.iso.datetime(),
});
export type VoiceNote = z.infer<typeof VoiceNoteSchema>;
