import { aiApi, tasksApi } from '@nexlegtiq/shared-api-client';
import type {
  AiFeedbackRequest,
  AiJob,
  AskCaseQuestionRequest,
  CreateAiSummaryRequest,
  CreateContractAnalysisRequest,
  CreateTaskRequest,
  CreateTasksFromSummaryRequest,
} from '@nexlegtiq/shared-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../auth';

const ai = aiApi(apiClient);
const tasks = tasksApi(apiClient);

/** Under `ai`: the realtime bridge refreshes the whole prefix on `ai.job.*` and `document.summary.ready` (D-129). */
export const aiKeys = {
  all: ['ai'] as const,
  usage: ['ai', 'usage'] as const,
  summariesAll: ['ai', 'summaries'] as const,
  summaries: (fileId: string) => ['ai', 'summaries', fileId] as const,
  session: (sessionId: string) => ['ai', 'summaries', 'session', sessionId] as const,
  voiceNote: (voiceNoteId: string) => ['ai', 'summaries', 'voice-note', voiceNoteId] as const,
  job: (jobId: string) => ['ai', 'job', jobId] as const,
  contract: (documentId: string) => ['ai', 'contract', documentId] as const,
  caseAnswer: (jobId: string) => ['ai', 'case-answer', jobId] as const,
};

/** Milliseconds between job checks while the socket is silent (the fallback to `ai.job.*` events). */
export const JOB_POLL_MS = 5_000;
export const isFinished = (job: AiJob | undefined): boolean =>
  job?.status === 'SUCCEEDED' || job?.status === 'FAILED';

export const useAiUsage = (enabled = true) =>
  useQuery({
    queryKey: aiKeys.usage,
    queryFn: ({ signal }) => ai.usage(signal),
    retry: false,
    enabled,
  });

export const useFileSummaries = (fileId: string) =>
  useQuery({
    queryKey: aiKeys.summaries(fileId),
    queryFn: ({ signal }) => ai.byFile(fileId, signal),
    retry: false,
  });

export const useAiJob = (jobId: string) =>
  useQuery({
    queryKey: aiKeys.job(jobId),
    queryFn: ({ signal }) => ai.job(jobId, signal),
    refetchInterval: (query) => (isFinished(query.state.data) ? false : JOB_POLL_MS),
    gcTime: 0,
  });

/** A stored summary (200) refreshes the list at once; a queued job (202) is followed by the caller. */
export function useRequestSummary(fileId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateAiSummaryRequest) => ai.request(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.summaries(fileId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

export const useSummaryFeedback = () =>
  useMutation({
    mutationFn: ({ id, body }: { id: string; body: AiFeedbackRequest }) => ai.feedback(id, body),
  });

export const useSessionSummaries = (sessionId: string) =>
  useQuery({
    queryKey: aiKeys.session(sessionId),
    queryFn: ({ signal }) => ai.bySession(sessionId, signal),
    retry: false,
  });

/** A session summary asked for: a stored one refreshes the session's list, a queued job is followed by the caller. */
export function useRequestSessionSummary(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (language: 'AR' | 'EN') =>
      ai.request({ sourceType: 'SESSION', sourceId: sessionId, language }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.session(sessionId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/** The current task suggestions from a voice note's transcript (D-299). */
export const useVoiceNoteSuggestions = (voiceNoteId: string) =>
  useQuery({
    queryKey: aiKeys.voiceNote(voiceNoteId),
    queryFn: ({ signal }) => ai.byVoiceNote(voiceNoteId, signal),
    retry: false,
  });

/** Suggestions asked for: stored ones refresh the note's list, a queued job is followed by the caller (D-299). */
export function useRequestVoiceNoteSuggestions(voiceNoteId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (language: 'AR' | 'EN') =>
      ai.request({ sourceType: 'VOICE_NOTE', sourceId: voiceNoteId, language }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.voiceNote(voiceNoteId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/** The picked next steps become tasks (D-179, D-299); the task lists refresh. */
export function useCreateTasksFromSummary() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: CreateTasksFromSummaryRequest }) =>
      ai.createTasks(id, body),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['tasks'] }),
  });
}

/** The document's contract analyses (D-282), under `ai` so `ai.job.*` events refresh them. */
export const useContractAnalyses = (documentId: string) =>
  useQuery({
    queryKey: aiKeys.contract(documentId),
    queryFn: ({ signal }) => ai.contractAnalyses(documentId, signal),
    retry: false,
  });

/** A stored analysis (200) refreshes the list at once; a queued job (202) is followed by the caller. */
export function useRequestContractAnalysis(documentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateContractAnalysisRequest) => ai.analyseContract(documentId, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: aiKeys.contract(documentId) });
      void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
    },
  });
}

/**
 * The recommendations the user picked and confirmed become tasks on the file (D-285): one `POST /tasks` each, in order,
 * `onCreated` told after each, so a failure part way leaves the rest picked; the task lists refresh either way.
 */
export function useCreateTasksFromRecommendations() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      bodies,
      onCreated,
    }: {
      readonly bodies: readonly CreateTaskRequest[];
      readonly onCreated: (index: number) => void;
    }) => {
      for (const [index, body] of bodies.entries()) {
        await tasks.create(body);
        onCreated(index);
      }
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['tasks'] }),
  });
}

/** A question about a file (D-290): the queued job is followed by the caller. */
export const useAskCase = (fileId: string) =>
  useMutation({ mutationFn: (body: AskCaseQuestionRequest) => ai.askCase(fileId, body) });

/** The answer of a finished question (kept 24 h on the server). */
export const useCaseAnswer = (fileId: string, jobId: string, ready: boolean) =>
  useQuery({
    queryKey: aiKeys.caseAnswer(jobId),
    queryFn: ({ signal }) => ai.caseAnswer(fileId, jobId, signal),
    enabled: ready,
    retry: false,
  });
