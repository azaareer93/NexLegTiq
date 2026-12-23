import { z } from 'zod';

import { longText } from './fields.js';

/** `POST /cases/:id/questions` (D-290): a question answered from the file's documents only — 202 `{jobId}`. */
export const AskCaseQuestionSchema = z.object({
  question: longText(1000).pipe(z.string().min(1, 'validation.required')),
  language: z.enum(['AR', 'EN']),
});
export type AskCaseQuestionRequest = z.infer<typeof AskCaseQuestionSchema>;

/**
 * A checked source of an answer (D-290): `quote` is cut from the document's own text at [`start`, `end`) of that
 * version's extracted text, never copied from the model.
 */
export const CaseAnswerCitationSchema = z.object({
  /** What the answer's `[n]` markers point at, from 1. */
  number: z.number().int().positive(),
  document: z.object({ id: z.uuid(), name: z.string(), versionNumber: z.number().int() }),
  chunkIndex: z.number().int().nonnegative(),
  quote: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});
export type CaseAnswerCitation = z.infer<typeof CaseAnswerCitationSchema>;

/**
 * `GET /cases/:id/questions/:jobId` (D-290), shown with the AI disclaimer. `PARTIALLY_VERIFIED`: a source the model named
 * failed the check and was removed. `NOT_FOUND`: the documents hold no answer that a checked source supports
 * (`answer` null, no citations).
 */
export const CaseAnswerSchema = z.object({
  status: z.enum(['VERIFIED', 'PARTIALLY_VERIFIED', 'NOT_FOUND']),
  answer: z.string().nullable(),
  citations: z.array(CaseAnswerCitationSchema),
  /** The file's documents that were searched: indexed, and visible to who asked. */
  documentsSearched: z.number().int().positive(),
  language: z.enum(['AR', 'EN']),
  provider: z.string(),
  model: z.string(),
  promptVersion: z.string(),
  createdAt: z.iso.datetime(),
});
export type CaseAnswer = z.infer<typeof CaseAnswerSchema>;
