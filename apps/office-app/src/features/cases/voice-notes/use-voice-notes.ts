import { voiceNotesApi } from '@nexlegtiq/shared-api-client';
import type { VoiceNoteInput } from '@nexlegtiq/shared-api-client';
import type { TranscriptionLanguage, VoiceNote } from '@nexlegtiq/shared-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

export const voiceNoteKey = (fileId: string) => [...caseKeys.detail(fileId), 'voice-notes'];

export const transcriptKey = (fileId: string, noteId: string) => [
  ...voiceNoteKey(fileId),
  noteId,
  'transcript',
];

/**
 * A scan takes seconds, a transcript about a minute for a 15-minute recording: look again while either runs, not once
 * it is known to be lost (`canRetry`, `canTranscribe` on a PENDING one).
 */
const SCAN_POLL_MS = 5_000;

const running = (note: VoiceNote) =>
  (note.status === 'SCANNING' && !note.canRetry) ||
  (note.transcriptStatus === 'PENDING' && !note.canTranscribe);

export const useVoiceNotes = (fileId: string) =>
  useQuery({
    queryKey: voiceNoteKey(fileId),
    queryFn: ({ signal }) => voiceNotesApi(apiClient, fileId).list(signal),
    refetchInterval: ({ state }) => (state.data?.some(running) ? SCAN_POLL_MS : false),
  });

/** The transcript of a DONE note (D-298), read when it is shown. */
export const useVoiceNoteTranscript = (fileId: string, noteId: string, enabled: boolean) =>
  useQuery({
    queryKey: transcriptKey(fileId, noteId),
    queryFn: ({ signal }) => voiceNotesApi(apiClient, fileId).transcript(noteId, signal),
    enabled,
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
    transcribe: useMutation({
      mutationFn: ({
        id,
        language,
      }: {
        readonly id: string;
        readonly language: TranscriptionLanguage;
      }) => api.transcribe(id, language),
      onSettled: () => void queryClient.invalidateQueries({ queryKey: voiceNoteKey(fileId) }),
    }),
    saveTranscript: useMutation({
      mutationFn: ({ id, text }: { readonly id: string; readonly text: string }) =>
        api.updateTranscript(id, text),
      onSuccess: (transcript) =>
        queryClient.setQueryData(transcriptKey(fileId, transcript.voiceNoteId), transcript),
    }),
  };
}
