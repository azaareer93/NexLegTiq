import { JURISDICTIONS, PARTY_TYPES, TEMPLATE_CATEGORIES } from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { plainText, searchText } from './fields.js';

/**
 * Merge fields a document template may use (MVP-188, D-272), written `{{client.fullName}}`. One catalogue for the editor
 * and the API, so both reject the same unknown field. `client` is the file's primary client; `parties[ROLE]` the file's
 * first party with that role (`PARTY_TYPES`); `user` whoever generates the document; `today` the date of generation.
 */
export const MERGE_FIELDS = {
  office: ['name', 'registrationNumber', 'taxId', 'phone', 'email', 'address', 'website'],
  client: [
    'displayName',
    'fullName',
    'companyName',
    'nationalId',
    'taxId',
    'phone',
    'email',
    'address',
  ],
  file: ['fileNumber', 'title', 'courtCaseNumber', 'courtName', 'judgeName', 'openingDate'],
  user: ['fullName', 'email', 'phone'],
} as const;
export const PARTY_MERGE_FIELDS = [
  'name',
  'nationalId',
  'taxId',
  'address',
  'phone',
  'email',
  'legalRepresentative',
] as const;

/** Every valid merge-field path, for pickers: `office.name`, …, `parties[PLAINTIFF].name`, …, `today`. */
export const MERGE_FIELD_PATHS: readonly string[] = [
  ...Object.entries(MERGE_FIELDS).flatMap(([group, fields]) =>
    fields.map((field) => `${group}.${field}`),
  ),
  ...PARTY_TYPES.flatMap((role) => PARTY_MERGE_FIELDS.map((field) => `parties[${role}].${field}`)),
  'today',
];
const KNOWN_PATHS = new Set(MERGE_FIELD_PATHS);

const TOKEN = /\{\{([^{}]*)\}\}/g;

/** At most this many unknown fields are reported, so one long body cannot produce thousands of error details. */
export const MAX_REPORTED_MERGE_FIELDS = 20;

/** Unknown merge fields in a template body (each once, in order, capped), and whether stray `{{`/`}}` remain. */
export function mergeFieldProblems(body: string): { unknown: string[]; malformed: boolean } {
  const unknown = new Set<string>();
  for (const [, inner = ''] of body.matchAll(TOKEN)) {
    const path = inner.trim();
    if (!KNOWN_PATHS.has(path)) unknown.add(path);
    if (unknown.size === MAX_REPORTED_MERGE_FIELDS) break;
  }
  const rest = body.replace(TOKEN, '');
  return { unknown: [...unknown], malformed: rest.includes('{{') || rest.includes('}}') };
}

const page = z.coerce.number().int().min(1).max(10_000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(50);
const atLeastOne = (body: object) => Object.keys(body).length > 0;

/** HTML of the template (sanitized by the API to the allowed subset, D-272); merge fields from the catalogue only. */
export const TemplateBodySchema = z
  .string()
  .trim()
  .min(1, 'validation.required')
  .max(200_000, 'validation.tooLong')
  .superRefine((body, ctx) => {
    const { unknown, malformed } = mergeFieldProblems(body);
    for (const field of unknown) {
      ctx.addIssue({ code: 'custom', message: 'validation.unknownMergeField', params: { field } });
    }
    if (malformed) ctx.addIssue({ code: 'custom', message: 'validation.malformedMergeField' });
  });

const fields = {
  nameAr: plainText(200),
  nameEn: plainText(200),
  category: z.enum(TEMPLATE_CATEGORIES),
  language: z.enum(['AR', 'EN']),
  /** The country the template is written for; null = any. */
  country: z.enum(JURISDICTIONS),
  body: TemplateBodySchema,
};

/** `POST /templates` (office) and `POST admin/templates` (platform). */
export const CreateDocumentTemplateSchema = z.object({
  nameAr: fields.nameAr,
  nameEn: fields.nameEn.optional(),
  category: fields.category,
  language: fields.language,
  country: fields.country.optional(),
  body: fields.body,
});
export type CreateDocumentTemplateRequest = z.infer<typeof CreateDocumentTemplateSchema>;

/** `PATCH /templates/:id` and `PATCH admin/templates/:id`: any subset; `null` clears the English name or country. */
export const UpdateDocumentTemplateSchema = z
  .object({
    nameAr: fields.nameAr,
    nameEn: fields.nameEn.nullable(),
    category: fields.category,
    language: fields.language,
    country: fields.country.nullable(),
    body: fields.body,
  })
  .partial()
  .refine(atLeastOne, 'validation.required');
export type UpdateDocumentTemplateRequest = z.infer<typeof UpdateDocumentTemplateSchema>;

/** `POST /templates/:id/duplicate`: an optional new Arabic name (default: the source's). */
export const DuplicateDocumentTemplateSchema = z.object({ nameAr: fields.nameAr.optional() });
export type DuplicateDocumentTemplateRequest = z.infer<typeof DuplicateDocumentTemplateSchema>;

/**
 * `GET /templates`: platform and the office's own, by Arabic name. `country` keeps the templates of that country and
 * those for any country.
 */
export const DocumentTemplateQuerySchema = z.object({
  category: z.enum(TEMPLATE_CATEGORIES).optional(),
  language: fields.language.optional(),
  country: fields.country.optional(),
  /** `PLATFORM` or `OFFICE` only; both when absent. */
  source: z.enum(['PLATFORM', 'OFFICE']).optional(),
  /** Part of the Arabic or English name (case-insensitive). */
  search: searchText(100).optional(),
  page,
  limit,
});
export type DocumentTemplateQuery = z.infer<typeof DocumentTemplateQuerySchema>;

/** `GET admin/templates`: the platform templates. */
export const AdminDocumentTemplateQuerySchema = DocumentTemplateQuerySchema.omit({ source: true });
export type AdminDocumentTemplateQuery = z.infer<typeof AdminDocumentTemplateQuerySchema>;

/** A row of the list (no body). */
export const DocumentTemplateSummarySchema = z.object({
  id: z.uuid(),
  nameAr: z.string(),
  nameEn: z.string().nullable(),
  category: z.enum(TEMPLATE_CATEGORIES),
  language: fields.language,
  country: z.enum(JURISDICTIONS).nullable(),
  /** A platform template: read-only to offices, which duplicate it to change it. */
  isPlatform: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DocumentTemplateSummary = z.infer<typeof DocumentTemplateSummarySchema>;

export const DocumentTemplateSchema = DocumentTemplateSummarySchema.extend({ body: z.string() });
export type DocumentTemplate = z.infer<typeof DocumentTemplateSchema>;
