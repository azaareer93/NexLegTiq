import { z } from 'zod';

/** The `ai` job that maps a file's documents to its claims (D-281). */
export const EVIDENCE_JOB = 'evidence-suggestions';

/** The usage feature (quota and cost) of evidence suggestions (D-281). */
export const EVIDENCE_FEATURE = 'EVIDENCE';

/** Documents read in one request, newest first: with their passages they fit one model call (D-281). */
export const MAX_EVIDENCE_DOCUMENTS = 30;

/**
 * The job's fields. `documentIds` are the documents the caller could see when asking (D-126: confidential ones only for
 * their people): the worker has no caller to check, so it reads these and nothing else.
 */
export const EvidenceFieldsSchema = z.object({
  fileId: z.uuid(),
  language: z.enum(['AR', 'EN']),
  documentIds: z.array(z.uuid()).min(1).max(MAX_EVIDENCE_DOCUMENTS),
  /** The caller is the office manager or works on the file: their run also replaces others' confidential proposals. */
  seesConfidential: z.boolean(),
});
export type EvidenceFields = z.infer<typeof EvidenceFieldsSchema>;

/** The same request while one is queued or running joins it (`AiJobs.enqueue`, D-148). */
export const evidenceDedupeKey = (fileId: string, language: string) =>
  `evidence:${fileId}:${language}`;
