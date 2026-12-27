import type { PortalConversation } from '@nexlegtiq/shared-contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { portalMessages, usePortalSession } from '../auth';

/** The portal has no socket yet (D-280): the open conversation and the unread count are polled. */
export const CONVERSATION_POLL_MS = 15_000;
export const UNREAD_POLL_MS = 60_000;

export const messageKeys = {
  all: ['portal', 'messages'] as const,
  unread: ['portal', 'messages', 'unread'] as const,
  conversation: (fileId: string) => ['portal', 'messages', 'file', fileId] as const,
};

export const useUnreadMessages = () =>
  useQuery({
    queryKey: messageKeys.unread,
    queryFn: ({ signal }) => portalMessages.unreadCount(signal),
    refetchInterval: UNREAD_POLL_MS,
    enabled: usePortalSession((state) => state.status === 'authenticated'),
  });

/** Pages newest first; the first page is polled while the tab is open. */
export const useConversation = (fileId: string) =>
  useInfiniteQuery({
    queryKey: messageKeys.conversation(fileId),
    queryFn: ({ pageParam, signal }) => portalMessages.conversation(fileId, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: PortalConversation) => last.nextCursor ?? undefined,
    refetchInterval: CONVERSATION_POLL_MS,
  });

export function useSendMessage(fileId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: string) => portalMessages.send(fileId, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: messageKeys.conversation(fileId) }),
  });
}

/** Marks the office's messages read, then refreshes the conversation (read marks) and the badge. */
export function useMarkRead(fileId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => portalMessages.markRead(fileId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: messageKeys.unread });
      void queryClient.invalidateQueries({ queryKey: messageKeys.conversation(fileId) });
    },
  });
}
