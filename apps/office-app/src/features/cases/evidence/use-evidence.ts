import { evidenceApi } from '@nexlegtiq/shared-api-client';
import type {
  CreateEvidenceSuggestionsRequest,
  CreateFileClaimRequest,
  DecideEvidenceSuggestionRequest,
  UpdateFileClaimRequest,
} from '@nexlegtiq/shared-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

const evidence = evidenceApi(apiClient);

/** Claims under the file's detail key; suggestions under `ai` so `ai.job.*` events refresh them (D-129). */
export const evidenceKeys = {
  claims: (fileId: string) => [...caseKeys.detail(fileId), 'claims'] as const,
  suggestions: (fileId: string) => ['ai', 'evidence', fileId] as const,
};

export const useClaims = (fileId: string) =>
  useQuery({
    queryKey: evidenceKeys.claims(fileId),
    queryFn: ({ signal }) => evidence.claims(fileId, signal),
  });

/** Only for `use:ai`: the API answers AI-005 while the office's AI is off, which the tab shows as such. */
export const useEvidenceSuggestions = (fileId: string, enabled: boolean) =>
  useQuery({
    queryKey: evidenceKeys.suggestions(fileId),
    queryFn: ({ signal }) => evidence.suggestions(fileId, signal),
    retry: false,
    enabled,
  });

export function useClaimMutations(fileId: string) {
  const queryClient = useQueryClient();
  // Rewording or deleting a claim drops its open suggestions (D-281): both lists are read again.
  const onSuccess = () => {
    void queryClient.invalidateQueries({ queryKey: evidenceKeys.claims(fileId) });
    void queryClient.invalidateQueries({ queryKey: evidenceKeys.suggestions(fileId) });
  };
  return {
    add: useMutation({
      mutationFn: (body: CreateFileClaimRequest) => evidence.addClaim(fileId, body),
      onSuccess,
    }),
    update: useMutation({
      mutationFn: ({ id, body }: { id: string; body: UpdateFileClaimRequest }) =>
        evidence.updateClaim(fileId, id, body),
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: (claimId: string) => evidence.removeClaim(fileId, claimId),
      onSuccess,
    }),
  };
}

export const useSuggestEvidence = (fileId: string) =>
  useMutation({
    mutationFn: (body: CreateEvidenceSuggestionsRequest) => evidence.suggest(fileId, body),
  });

export function useDecideSuggestion(fileId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: DecideEvidenceSuggestionRequest }) =>
      evidence.decide(fileId, id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: evidenceKeys.suggestions(fileId) });
      // An accepted support writes a timeline event.
      void queryClient.invalidateQueries({ queryKey: [...caseKeys.detail(fileId), 'timeline'] });
    },
  });
}
