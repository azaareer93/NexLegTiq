import { z } from 'zod';

/**
 * `GET /users/me/calendar-feed` (MVP-200, D-286): the caller's private iCal subscription. The feed link holds a secret
 * token that is shown only when it is issued (`IssuedCalendarFeedSchema`); afterwards only its settings are readable.
 */
export const CalendarFeedSchema = z.object({
  active: z.boolean(),
  /** Due dates of the caller's open tasks as all-day events, besides hearings. */
  includeTasks: z.boolean(),
  /** The primary client's name in each hearing's title; off by default (no client PII unless opted in). */
  includeClientNames: z.boolean(),
  createdAt: z.iso.datetime().nullable(),
  lastFetchedAt: z.iso.datetime().nullable(),
});
export type CalendarFeed = z.infer<typeof CalendarFeedSchema>;

/** `POST /users/me/calendar-feed`: a new link (the old one, if any, stops working at once). Only here is the token. */
export const IssuedCalendarFeedSchema = CalendarFeedSchema.extend({
  /** API path of the feed, `/api/v1/ics/<token>.ics`; the app prefixes the API origin (`https://` or `webcal://`). */
  path: z.string().regex(/^\/api\/v1\/ics\/[A-Za-z0-9_-]{43}\.ics$/),
});
export type IssuedCalendarFeed = z.infer<typeof IssuedCalendarFeedSchema>;

/** Body of `POST` (both optional, defaults: tasks on, client names off) and `PATCH` (at least one) of the feed. */
export const CalendarFeedOptionsSchema = z.object({
  includeTasks: z.boolean(),
  includeClientNames: z.boolean(),
});
export const IssueCalendarFeedSchema = CalendarFeedOptionsSchema.partial();
export type IssueCalendarFeedRequest = z.infer<typeof IssueCalendarFeedSchema>;
export const UpdateCalendarFeedSchema = CalendarFeedOptionsSchema.partial().refine(
  (body) => Object.keys(body).length > 0,
  'validation.required',
);
export type UpdateCalendarFeedRequest = z.infer<typeof UpdateCalendarFeedSchema>;
