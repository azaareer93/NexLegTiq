import { z } from 'zod';

import { MERGE_FIELD_PATHS } from './document-template.contract.js';

const KNOWN_PATHS = new Set(MERGE_FIELD_PATHS);

/** What a generated document is written as (MVP-189, D-283). */
export const GENERATED_DOCUMENT_FORMATS = ['PDF', 'DOCX'] as const;
export const GENERATED_DOCUMENT_STATUSES = ['QUEUED', 'READY', 'FAILED'] as const;

/**
 * Values the user typed for merge fields, by path (`client.nationalId`, `parties[PLAINTIFF].name`): they replace the
 * file's value or fill a missing one. Plain text, escaped when filled in (D-272); a blank value leaves the field as is.
 */
export const MergeOverridesSchema = z
  .record(z.string(), z.string().trim().max(2000, 'validation.tooLong'))
  .superRefine((overrides, ctx) => {
    for (const field of Object.keys(overrides)) {
      if (!KNOWN_PATHS.has(field)) {
        ctx.addIssue({
          code: 'custom',
          message: 'validation.unknownMergeField',
          params: { field },
          path: [field],
        });
      }
    }
  });
export type MergeOverrides = z.infer<typeof MergeOverridesSchema>;

/** `POST /cases/:id/generated-documents/preview`: the template filled from the file, before generating it. */
export const GenerateDocumentPreviewSchema = z.object({
  templateId: z.uuid(),
  overrides: MergeOverridesSchema.default({}),
});
export type GenerateDocumentPreviewRequest = z.infer<typeof GenerateDocumentPreviewSchema>;

/** `POST /cases/:id/generated-documents`: 202 with the job; the worker stores the Document. */
export const GenerateDocumentSchema = GenerateDocumentPreviewSchema.extend({
  format: z.enum(GENERATED_DOCUMENT_FORMATS),
});
export type GenerateDocumentRequest = z.infer<typeof GenerateDocumentSchema>;

/** The filled body (sanitized HTML, values escaped), the fields it uses and those still without a value. */
export const GeneratedDocumentPreviewSchema = z.object({
  html: z.string(),
  fields: z.array(z.string()),
  /** Listed before generating: they print as a blank line unless given in `overrides`. */
  missingFields: z.array(z.string()),
});
export type GeneratedDocumentPreview = z.infer<typeof GeneratedDocumentPreviewSchema>;

/** A generation job (`id` is the job id): poll `GET /cases/:id/generated-documents/:jobId` until READY or FAILED. */
export const GeneratedDocumentSchema = z.object({
  id: z.uuid(),
  fileId: z.uuid(),
  templateId: z.uuid(),
  templateName: z.string(),
  format: z.enum(GENERATED_DOCUMENT_FORMATS),
  status: z.enum(GENERATED_DOCUMENT_STATUSES),
  /** The document made, once READY (null again if it was deleted for good). */
  documentId: z.uuid().nullable(),
  errorCode: z.string().nullable(),
  missingFields: z.array(z.string()),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type GeneratedDocument = z.infer<typeof GeneratedDocumentSchema>;
