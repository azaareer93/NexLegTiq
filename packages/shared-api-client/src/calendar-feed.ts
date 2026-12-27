import { CalendarFeedSchema, IssuedCalendarFeedSchema } from '@nexlegtiq/shared-contracts';
import type {
  CalendarFeed,
  IssueCalendarFeedRequest,
  IssuedCalendarFeed,
  UpdateCalendarFeedRequest,
} from '@nexlegtiq/shared-contracts';

import type { ApiClient } from './api-client.js';

const PATH = 'users/me/calendar-feed';

/** The signed-in user's private calendar subscription (MVP-200, D-286). */
export function calendarFeedApi(client: ApiClient) {
  return {
    get: (signal?: AbortSignal): Promise<CalendarFeed> =>
      client.request({ method: 'GET', path: PATH, signal }, CalendarFeedSchema),
    /** A new link; the only answer that holds it. An existing link stops working at once. */
    issue: (body: IssueCalendarFeedRequest = {}): Promise<IssuedCalendarFeed> =>
      client.request({ method: 'POST', path: PATH, body }, IssuedCalendarFeedSchema),
    update: (body: UpdateCalendarFeedRequest): Promise<CalendarFeed> =>
      client.request({ method: 'PATCH', path: PATH, body }, CalendarFeedSchema),
    revoke: (): Promise<void> => client.request({ method: 'DELETE', path: PATH }),
  };
}
