import { z } from 'zod';

/** An export of the office's data (MVP-106, D-184): a ZIP prepared in the background, downloadable until it expires. */
export const OfficeExportSchema = z.object({
  id: z.uuid(),
  status: z.enum(['QUEUED', 'RUNNING', 'READY', 'FAILED']),
  requestedBy: z.object({ id: z.uuid(), fullName: z.string() }),
  sizeBytes: z.string().regex(/^\d+$/).nullable(),
  /** SHA-256 of the ZIP (hex), to check the download. */
  checksum: z.string().nullable(),
  errorCode: z.string().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type OfficeExport = z.infer<typeof OfficeExportSchema>;

/** `GET /offices/me/exports/:id/download`: a short link (D-013), asked for each time. */
export const OfficeExportDownloadSchema = z.object({
  downloadUrl: z.url(),
  expiresIn: z.number().int().positive(),
});
export type OfficeExportDownload = z.infer<typeof OfficeExportDownloadSchema>;

/** A value an export could not decrypt (D-296): named by table, row and column, never by its content. */
export const UnreadableValueSchema = z.object({
  entity: z.string(),
  id: z.string(),
  field: z.string(),
});
export type UnreadableValue = z.infer<typeof UnreadableValueSchema>;

/** `GET /users/me/export` (D-184): the caller's own data, saved by the app as a JSON file. */
export const UserExportSchema = z
  .object({
    format: z.literal('nexlegtiq-user-export/1'),
    createdAt: z.iso.datetime(),
    profile: z.record(z.string(), z.unknown()),
    tasks: z.array(z.unknown()),
    timeEntries: z.array(z.unknown()),
    notes: z.array(z.unknown()),
    audit: z.array(z.unknown()),
    /** Values left null because they could not be decrypted (D-296); empty when every value was read. */
    unreadable: z.array(UnreadableValueSchema).optional(),
  })
  .loose();
export type UserExport = z.infer<typeof UserExportSchema>;
