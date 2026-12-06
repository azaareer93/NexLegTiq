import { z } from 'zod';

/** The `ai` job that analyses a contract (D-274). */
export const ANALYZE_CONTRACT_JOB = 'analyze-contract';

/** The usage feature the office's AI quota counts it under (D-274). */
export const CONTRACT_ANALYSIS_FEATURE = 'CONTRACT_ANALYSIS';

/**
 * The key two requests for the same analysis share while one is queued or running (`AiJobs.enqueue`). A forced
 * re-analysis has its own key: joining a plain job would return the old analysis instead of a new one.
 */
export const contractAnalysisDedupeKey = (
  documentId: string,
  versionNumber: number,
  language: 'AR' | 'EN',
  force: boolean,
) => `contract:${documentId}:v${versionNumber}:${language}${force ? ':force' : ''}`;

export const AnalyzeContractFieldsSchema = z.object({
  documentId: z.uuid(),
  /** The version asked for: a newer one uploaded meanwhile ends the job as superseded. */
  versionNumber: z.number().int().positive(),
  language: z.enum(['AR', 'EN']),
  /** A re-analysis: store a newer row even though one exists (append-only, reads take the newest). */
  force: z.boolean().optional(),
});
