import { calendarFeedApi } from '@nexlegtiq/shared-api-client';
import type {
  CalendarFeed,
  IssueCalendarFeedRequest,
  UpdateCalendarFeedRequest,
} from '@nexlegtiq/shared-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { API_URL, apiClient } from '../../auth';

const feeds = calendarFeedApi(apiClient);
export const calendarFeedKey = ['profile', 'calendar-feed'] as const;

/** The two forms of a feed link: `https://` to paste (Google) and `webcal://` to open in a calendar app. */
export function feedLinks(
  path: string,
  apiUrl: string = API_URL,
): { https: string; webcal: string } {
  const https = new URL(path, apiUrl).toString();
  return { https, webcal: https.replace(/^https?:/, 'webcal:') };
}

export const useCalendarFeed = (enabled = true) =>
  useQuery({
    queryKey: calendarFeedKey,
    queryFn: ({ signal }) => feeds.get(signal),
    enabled,
  });

function useFeedWrite<A, R extends CalendarFeed | void>(write: (args: A) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    // Nothing secret goes into the cache: the link is dropped from what is stored.
    onSuccess: (saved) => {
      if (!saved) {
        queryClient.setQueryData<CalendarFeed>(calendarFeedKey, (old) =>
          old ? { ...old, active: false, createdAt: null, lastFetchedAt: null } : old,
        );
        return;
      }
      const { active, includeTasks, includeClientNames, createdAt, lastFetchedAt } = saved;
      queryClient.setQueryData<CalendarFeed>(calendarFeedKey, {
        active,
        includeTasks,
        includeClientNames,
        createdAt,
        lastFetchedAt,
      });
    },
    gcTime: 0,
  });
}

export const useIssueCalendarFeed = () =>
  useFeedWrite((body: IssueCalendarFeedRequest) => feeds.issue(body));
export const useUpdateCalendarFeed = () =>
  useFeedWrite((body: UpdateCalendarFeedRequest) => feeds.update(body));
export const useRevokeCalendarFeed = () => useFeedWrite(() => feeds.revoke());
