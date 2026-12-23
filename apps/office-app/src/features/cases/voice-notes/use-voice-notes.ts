import { voiceNotesApi } from '@nexlegtiq/shared-api-client';
import type { VoiceNoteInput } from '@nexlegtiq/shared-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

export const voiceNoteKey = (fileId: string) => [...caseKeys.detail(fileId), 'voice-notes'];

/** A scan takes seconds: look again while one is running, not once it is known to be lost (`canRetry`). */
const SCAN_POLL_MS = 5_000;

export const useVoiceNotes = (fileId: string) =>
  useQuery({
    queryKey: voiceNoteKey(fileId),
    queryFn: ({ signal }) => voiceNotesApi(apiClient, fileId).list(signal),
    refetchInterval: ({ state }) =>
      state.data?.some((note) => note.status === 'SCANNING' && !note.canRetry)
        ? SCAN_POLL_MS
        : false,
  });

export function useVoiceNoteMutations(fileId: string) {
  const queryClient = useQueryClient();
  const api = voiceNotesApi(apiClient, fileId);
  const onSettled = () => {
    void queryClient.invalidateQueries({ queryKey: voiceNoteKey(fileId) });
    void queryClient.invalidateQueries({ queryKey: [...caseKeys.detail(fileId), 'timeline'] });
  };
  return {
    add: useMutation({
      mutationFn: ({
        input,
        onProgress,
      }: {
        readonly input: VoiceNoteInput;
        readonly onProgress: (fraction: number) => void;
      }) => api.upload(input, onProgress),
      onSettled,
    }),
    retry: useMutation({ mutationFn: (id: string) => api.retry(id), onSettled }),
    remove: useMutation({ mutationFn: (id: string) => api.remove(id), onSettled }),
    link: useMutation({ mutationFn: (id: string) => api.downloadLink(id) }),
  };
}
