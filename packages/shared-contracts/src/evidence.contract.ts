import {
  CLAIM_KINDS,
  EVIDENCE_STRENGTHS,
  EVIDENCE_SUGGESTION_KINDS,
  EVIDENCE_SUGGESTION_STATUSES,
} from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { longText } from './fields.js';

/** Most claims and defences a file lists (D-281): all of them go into one evidence request. */
export const MAX_FILE_CLAIMS = 30;

const ClaimTextSchema = longText(1000).pipe(z.string().min(1, 'validation.required'));

/** `POST /cases/:id/claims` (D-281): a claim of the client or a defence, as short plain text. */
export const CreateFileClaimSchema = z.object({
  kind: z.enum(CLAIM_KINDS),
  text: ClaimTextSchema,
});
export type CreateFileClaimRequest = z.input<typeof CreateFileClaimSchema>;

/** `PATCH /cases/:id/claims/:claimId`: only the fields sent change. */
export const UpdateFileClaimSchema = z
  .object({ kind: z.enum(CLAIM_KINDS), text: ClaimTextSchema })
  .partial();
export type UpdateFileClaimRequest = z.infer<typeof UpdateFileClaimSchema>;

export const FileClaimSchema = z.object({
  id: z.uuid(),
  fileId: z.uuid(),
  kind: z.enum(CLAIM_KINDS),
  text: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type FileClaim = z.infer<typeof FileClaimSchema>;

/** `POST /cases/:id/evidence-suggestions` (D-281): the language of the rationales and missing-evidence items. */
export const CreateEvidenceSuggestionsSchema = z.object({ language: z.enum(['AR', 'EN']) });
export type CreateEvidenceSuggestionsRequest = z.infer<typeof CreateEvidenceSuggestionsSchema>;

/**
 * An AI suggestion for a claim (D-281). A `SUPPORT` names the document version read, an excerpt found verbatim in its
 * text and a strength; a `MISSING` (document, excerpt and strength null) says in `rationale` what evidence is lacking.
 * Only `ACCEPTED` supports count as the claim's linked evidence.
 */
export const EvidenceSuggestionSchema = z.object({
  id: z.uuid(),
  claimId: z.uuid(),
  kind: z.enum(EVIDENCE_SUGGESTION_KINDS),
  document: z
    .object({ id: z.uuid(), name: z.string(), versionNumber: z.number().int() })
    .nullable(),
  excerpt: z.string().nullable(),
  strength: z.enum(EVIDENCE_STRENGTHS).nullable(),
  rationale: z.string(),
  status: z.enum(EVIDENCE_SUGGESTION_STATUSES),
  language: z.enum(['AR', 'EN']),
  model: z.string(),
  decidedById: z.uuid().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type EvidenceSuggestion = z.infer<typeof EvidenceSuggestionSchema>;

/** `PATCH /cases/:id/evidence-suggestions/:suggestionId` (D-281): a user accepts or rejects a suggestion. */
export const DecideEvidenceSuggestionSchema = z.object({
  status: z.enum(['ACCEPTED', 'REJECTED']),
});
export type DecideEvidenceSuggestionRequest = z.infer<typeof DecideEvidenceSuggestionSchema>;
