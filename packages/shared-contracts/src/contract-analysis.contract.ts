import { AI_RISK_LEVELS, JURISDICTIONS } from '@nexlegtiq/shared-types';
import { z } from 'zod';

/** `POST /documents/:id/contract-analysis` (D-282): analyse the document's current version — 202 `{jobId}`, or 200 when stored. */
export const CreateContractAnalysisSchema = z.object({
  language: z.enum(['AR', 'EN']),
  /** Analyse again although an analysis of this version, language and prompt is stored (counts against the quota). */
  force: z.boolean().default(false),
});
export type CreateContractAnalysisRequest = z.input<typeof CreateContractAnalysisSchema>;

/** A clause the model found risky; `excerpt` is verbatim from the document (excerpts not found there are dropped). */
export const ContractClauseSchema = z.object({
  title: z.string(),
  excerpt: z.string(),
  risk: z.enum(AI_RISK_LEVELS),
  explanation: z.string(),
});
export type ContractClause = z.infer<typeof ContractClauseSchema>;

/**
 * A contract analysis against the file's jurisdiction (D-282): always shown with the AI disclaimer (D-057);
 * recommendations are suggestions a lawyer confirms, never applied on their own.
 */
export const ContractAnalysisSchema = z.object({
  id: z.uuid(),
  documentId: z.uuid(),
  fileId: z.uuid(),
  versionNumber: z.number().int().positive(),
  language: z.enum(['AR', 'EN']),
  jurisdiction: z.enum(JURISDICTIONS),
  riskScore: z.number().int().min(0).max(100),
  riskLevel: z.enum(AI_RISK_LEVELS),
  clauses: z.array(ContractClauseSchema),
  missingClauses: z.array(z.string()),
  recommendations: z.array(z.string()),
  /** Clauses the model quoted with text the document does not contain: dropped, counted here. */
  droppedClauses: z.number().int().nonnegative(),
  provider: z.string(),
  model: z.string(),
  promptVersion: z.string(),
  chunks: z.number().int().positive(),
  createdAt: z.iso.datetime(),
});
export type ContractAnalysis = z.infer<typeof ContractAnalysisSchema>;
