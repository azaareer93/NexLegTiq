import { createHash } from 'node:crypto';

import { CaseAnswerSchema } from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

/** The `ai` job that answers a question about a file (D-290). */
export const CASE_QA_JOB = 'case-question';
/** The usage feature (quota and cost) of case questions. */
export const CASE_QA_FEATURE = 'CASE_QA';
/** How long an answer stays readable by who asked: the session's, not a record of the case. */
export const CASE_ANSWER_TTL_SECONDS = 86_400;

/**
 * `documentIds`: the documents the caller could see when asking (D-126) — the worker has no caller to check, so it
 * searches these and nothing else. The question may name people: it waits in Redis encrypted.
 */
export const CaseQaFieldsSchema = z.object({
  fileId: z.uuid(),
  language: z.enum(['AR', 'EN']),
  questionEncrypted: z.string().min(1),
  documentIds: z.array(z.uuid()).min(1),
});

export const questionContext = (officeId: string, fileId: string) =>
  `case_questions.question:${officeId}:${fileId}`;

/** The same question asked again while it is queued or running joins that job (`AiJobs.enqueue`, D-148). */
export const caseQaDedupeKey = (fileId: string, language: string, question: string) =>
  `case-qa:${fileId}:${language}:${createHash('sha256').update(question).digest('hex')}`;

/** Cache parts under `o:{officeId}:ai:` (D-058). */
export const answerKey = (jobId: string) => ['case-qa', 'job', jobId];

/** The answer as it is kept: with its file and every document the model read, to check the reader's access again. */
export const StoredAnswerSchema = z.object({
  fileId: z.uuid(),
  documentIds: z.array(z.uuid()),
  answer: CaseAnswerSchema,
});
export type StoredAnswer = z.infer<typeof StoredAnswerSchema>;
