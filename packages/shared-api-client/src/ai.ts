import {
  AiFeedbackCreatedSchema,
  AiJobAcceptedSchema,
  AiJobSchema,
  AiSummaryListItemSchema,
  AiSummarySchema,
  AiUsageSummarySchema,
  CaseAnswerSchema,
  ContractAnalysisSchema,
  LegalResearchSchema,
  TaskSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiFeedbackCreated,
  AiFeedbackRequest,
  AiJob,
  AiJobAccepted,
  AiSummary,
  AiSummaryListItem,
  AiUsageSummary,
  AskCaseQuestionRequest,
  CaseAnswer,
  ContractAnalysis,
  CreateAiSummaryRequest,
  CreateContractAnalysisRequest,
  CreateLegalResearchRequest,
  CreateTasksFromSummaryRequest,
  LegalResearch,
  Task,
} from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

import type { ApiClient } from './api-client.js';

/** The two answers of `POST /ai/summaries` (D-148): a stored summary (200) or a queued job (202), told apart by `jobId`. */
const RequestAnswerSchema = z.union([AiJobAcceptedSchema, AiSummarySchema]);
/** The two answers of `POST /ai/research` (D-256): a recent answer (200) or a queued job (202). */
const ResearchAnswerSchema = z.union([AiJobAcceptedSchema, LegalResearchSchema]);
/** The two answers of `POST /documents/:id/contract-analysis` (D-282): a stored analysis (200) or a queued job (202). */
const ContractAnswerSchema = z.union([AiJobAcceptedSchema, ContractAnalysisSchema]);

/** AI summaries, jobs and usage (D-130, D-144, D-148). */
export function aiApi(client: ApiClient) {
  return {
    /** The file's summaries, newest version of each document and language, with the document they belong to. */
    byFile: (fileId: string, signal?: AbortSignal): Promise<AiSummaryListItem[]> =>
      client.request(
        { method: 'GET', path: 'ai/summaries', query: { fileId }, signal },
        AiSummaryListItemSchema.array(),
      ),
    byDocument: (documentId: string, signal?: AbortSignal): Promise<AiSummary[]> =>
      client.request(
        {
          method: 'GET',
          path: 'ai/summaries',
          query: { sourceType: 'DOCUMENT', sourceId: documentId },
          signal,
        },
        AiSummarySchema.array(),
      ),
    /** The current summaries of a session's minutes, one per language (D-179). */
    bySession: (sessionId: string, signal?: AbortSignal): Promise<AiSummary[]> =>
      client.request(
        {
          method: 'GET',
          path: 'ai/summaries',
          query: { sourceType: 'SESSION', sourceId: sessionId },
          signal,
        },
        AiSummarySchema.array(),
      ),
    /** The current task suggestions from a voice note's transcript, one per language (D-299). */
    byVoiceNote: (voiceNoteId: string, signal?: AbortSignal): Promise<AiSummary[]> =>
      client.request(
        {
          method: 'GET',
          path: 'ai/summaries',
          query: { sourceType: 'VOICE_NOTE', sourceId: voiceNoteId },
          signal,
        },
        AiSummarySchema.array(),
      ),
    /** Tasks from the next steps the user picked on a session or voice note summary (D-179, D-299): all or none. */
    createTasks: (summaryId: string, body: CreateTasksFromSummaryRequest): Promise<Task[]> =>
      client.request(
        {
          method: 'POST',
          path: `ai/summaries/${encodeURIComponent(summaryId)}/create-tasks`,
          body,
        },
        TaskSchema.array(),
      ),
    /** A stored summary comes back as is; otherwise a job to follow (`GET /jobs/:id`, `ai.job.*`). `force` regenerates. */
    request: (body: CreateAiSummaryRequest): Promise<AiSummary | AiJobAccepted> =>
      client.request({ method: 'POST', path: 'ai/summaries', body }, RequestAnswerSchema),
    feedback: (summaryId: string, body: AiFeedbackRequest): Promise<AiFeedbackCreated> =>
      client.request(
        { method: 'POST', path: `ai/summaries/${encodeURIComponent(summaryId)}/feedback`, body },
        AiFeedbackCreatedSchema,
      ),
    job: (jobId: string, signal?: AbortSignal): Promise<AiJob> =>
      client.request(
        { method: 'GET', path: `jobs/${encodeURIComponent(jobId)}`, signal },
        AiJobSchema,
      ),
    /** A general legal question (D-256): a recent answer comes back as is, otherwise a job to follow. */
    research: (body: CreateLegalResearchRequest): Promise<LegalResearch | AiJobAccepted> =>
      client.request({ method: 'POST', path: 'ai/research', body }, ResearchAnswerSchema),
    /** The answer of a finished research job of the caller (kept 24 h). */
    researchResult: (jobId: string, signal?: AbortSignal): Promise<LegalResearch> =>
      client.request(
        { method: 'GET', path: `ai/research/${encodeURIComponent(jobId)}`, signal },
        LegalResearchSchema,
      ),
    /** The newest contract analysis per language of the document's current version (D-282). */
    contractAnalyses: (documentId: string, signal?: AbortSignal): Promise<ContractAnalysis[]> =>
      client.request(
        {
          method: 'GET',
          path: `documents/${encodeURIComponent(documentId)}/contract-analysis`,
          signal,
        },
        ContractAnalysisSchema.array(),
      ),
    /** A stored analysis comes back as is; otherwise a job to follow. `force` analyses again. */
    analyseContract: (
      documentId: string,
      body: CreateContractAnalysisRequest,
    ): Promise<ContractAnalysis | AiJobAccepted> =>
      client.request(
        {
          method: 'POST',
          path: `documents/${encodeURIComponent(documentId)}/contract-analysis`,
          body,
        },
        ContractAnswerSchema,
      ),
    /** A question about a file, answered from its documents (D-290): a job to follow. */
    askCase: (fileId: string, body: AskCaseQuestionRequest): Promise<AiJobAccepted> =>
      client.request(
        { method: 'POST', path: `cases/${encodeURIComponent(fileId)}/questions`, body },
        AiJobAcceptedSchema,
      ),
    /** The answer of a finished question of the caller (kept 24 h). */
    caseAnswer: (fileId: string, jobId: string, signal?: AbortSignal): Promise<CaseAnswer> =>
      client.request(
        {
          method: 'GET',
          path: `cases/${encodeURIComponent(fileId)}/questions/${encodeURIComponent(jobId)}`,
          signal,
        },
        CaseAnswerSchema,
      ),
    usage: (signal?: AbortSignal): Promise<AiUsageSummary> =>
      client.request({ method: 'GET', path: 'ai/usage', signal }, AiUsageSummarySchema),
  };
}
