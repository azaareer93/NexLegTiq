import { mergeFieldProblems } from '@nexlegtiq/shared-contracts';
import type {
  DocumentTemplate,
  DocumentTemplateQuery,
  DocumentTemplateSummary,
} from '@nexlegtiq/shared-contracts';
import type { ApiErrorDetail } from '@nexlegtiq/shared-types';

import { sanitizeTemplateHtml } from './template-html';
import { ValidationException } from '../../common/errors/app.exception';
import type { Prisma } from '../../generated/prisma/client';

export const SUMMARY_SELECT = {
  id: true,
  officeId: true,
  nameAr: true,
  nameEn: true,
  category: true,
  language: true,
  country: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.DocumentTemplateSelect;
export const TEMPLATE_SELECT = {
  ...SUMMARY_SELECT,
  body: true,
} satisfies Prisma.DocumentTemplateSelect;

type SummaryRow = Prisma.DocumentTemplateGetPayload<{ select: typeof SUMMARY_SELECT }>;
type TemplateRow = Prisma.DocumentTemplateGetPayload<{ select: typeof TEMPLATE_SELECT }>;

export const toSummary = ({
  officeId,
  createdAt,
  updatedAt,
  ...row
}: SummaryRow): DocumentTemplateSummary => ({
  ...row,
  isPlatform: officeId === null,
  createdAt: createdAt.toISOString(),
  updatedAt: updatedAt.toISOString(),
});

export const toTemplate = ({ body, ...row }: TemplateRow): DocumentTemplate => ({
  ...toSummary(row),
  body,
});

/** The list filters shared by the office and the admin list; `country` also keeps the any-country templates. */
export function templateWhere(
  query: Omit<DocumentTemplateQuery, 'source' | 'page' | 'limit'>,
): Prisma.DocumentTemplateWhereInput {
  const text = query.search && { contains: query.search, mode: 'insensitive' as const };
  const and: Prisma.DocumentTemplateWhereInput[] = [];
  if (query.country) and.push({ OR: [{ country: query.country }, { country: null }] });
  if (text) and.push({ OR: [{ nameAr: text }, { nameEn: text }] });
  return {
    ...(query.category && { category: query.category }),
    ...(query.language && { language: query.language }),
    ...(and.length > 0 && { AND: and }),
  };
}

/**
 * The body as stored: sanitized to the allowed subset (D-272), then its merge fields checked again — dropping a tag can
 * join braces the contract saw apart (`{<a></a>{x}}`).
 */
export function cleanBody(body: string): string {
  const clean = sanitizeTemplateHtml(body);
  const { unknown, malformed } = mergeFieldProblems(clean);
  const details: ApiErrorDetail[] = unknown.map((field) => ({
    field: 'body',
    message: 'validation.unknownMergeField',
    params: { field },
  }));
  if (malformed) details.push({ field: 'body', message: 'validation.malformedMergeField' });
  if (details.length > 0) throw new ValidationException(details);
  if (clean.trim() === '') {
    throw new ValidationException([{ field: 'body', message: 'validation.required' }]);
  }
  return clean;
}

/** Audit values of a template write: the body by its length only (it can be long, and the row keeps the change). */
export function auditValues(values: Record<string, unknown>): Record<string, unknown> {
  const { body, ...rest } = values;
  return typeof body === 'string' ? { ...rest, bodyLength: body.length } : rest;
}
