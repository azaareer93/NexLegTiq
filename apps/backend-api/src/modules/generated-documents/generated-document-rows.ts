import type { GeneratedDocument } from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

import { ResourceNotFoundException } from '../../common/errors/app.exception';
import type { Prisma } from '../../generated/prisma/client';

/** `report` queue (D-283): fill a template and store the result as a document of the file. */
export const GENERATE_DOCUMENT_JOB = 'generate-document';
export const GenerateDocumentJobSchema = z.object({
  generatedDocumentId: z.uuid(),
  /** The user's overrides, encrypted (`overridesContext`): values may be identity numbers, never plain in Redis. */
  overrides: z.string().optional(),
});
export type GenerateDocumentJob = z.infer<typeof GenerateDocumentJobSchema>;

/** Additional data of the encrypted overrides: bound to the office and the job (D-056). */
export const overridesContext = (officeId: string, id: string) =>
  `generated_documents.overrides:${officeId}:${id}`;

export const TEMPLATE_FIELDS = {
  id: true,
  nameAr: true,
  nameEn: true,
  category: true,
  language: true,
  body: true,
  updatedAt: true,
} as const satisfies Prisma.DocumentTemplateSelect;
export type TemplateRow = Prisma.DocumentTemplateGetPayload<{ select: typeof TEMPLATE_FIELDS }>;

/** A platform template or the office's own (the tenant extension reads both, D-037); another office's → 404. */
export async function findTemplate(
  db: { documentTemplate: { findFirst(args: object): Promise<unknown> } },
  id: string,
): Promise<TemplateRow> {
  const row = (await db.documentTemplate.findFirst({
    where: { id },
    select: TEMPLATE_FIELDS,
  })) as TemplateRow | null;
  if (!row) throw new ResourceNotFoundException();
  return row;
}

/** The template's name in its own language. */
export const templateName = (template: Pick<TemplateRow, 'nameAr' | 'nameEn' | 'language'>) =>
  template.language === 'EN' ? (template.nameEn ?? template.nameAr) : template.nameAr;

export const GENERATED_SELECT = {
  id: true,
  fileId: true,
  templateId: true,
  templateName: true,
  format: true,
  status: true,
  documentId: true,
  errorCode: true,
  missingFields: true,
  createdAt: true,
  completedAt: true,
} as const satisfies Prisma.GeneratedDocumentSelect;
type GeneratedRow = Prisma.GeneratedDocumentGetPayload<{ select: typeof GENERATED_SELECT }>;

export const toGeneratedDocument = (row: GeneratedRow): GeneratedDocument => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
});
