import { portalThreadsApi } from '@nexlegtiq/shared-api-client';
import type { OfficePortalConversation } from '@nexlegtiq/shared-contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

const threads = portalThreadsApi(apiClient);

/** Under the file's detail key: the `portal.message` event refreshes them (realtime bridge). */
export const portalThreadKeys = {
  list: (fileId: string) => [...caseKeys.detail(fileId), 'portal-threads'] as const,
  conversation: (fileId: string, threadId: string) =>
    [...caseKeys.detail(fileId), 'portal-threads', threadId] as const,
};

export const usePortalThreads = (fileId: string, enabled = true) =>
  useQuery({
    queryKey: portalThreadKeys.list(fileId),
    queryFn: ({ signal }) => threads.threads(fileId, signal),
    enabled,
  });

/** Pages newest first; older pages on demand. */
export const usePortalConversation = (fileId: string, threadId: string) =>
  useInfiniteQuery({
    queryKey: portalThreadKeys.conversation(fileId, threadId),
    queryFn: ({ pageParam, signal }) => threads.conversation(fileId, threadId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: OfficePortalConversation) => last.nextCursor ?? undefined,
  });

export function useReplyToClient(fileId: string, threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: string) => threads.send(fileId, threadId, body),
    // Replying marks the client's earlier messages read too (D-280).
    onSuccess: () => queryClient.invalidateQueries({ queryKey: portalThreadKeys.list(fileId) }),
  });
}

export function useMarkThreadRead(fileId: string, threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => threads.markRead(fileId, threadId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: portalThreadKeys.list(fileId) }),
  });
}
