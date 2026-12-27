import { PORTAL_THREAD_STATUSES } from '@nexlegtiq/shared-types';
import { z } from 'zod';

import { longText } from './fields.js';

/**
 * Portal messaging (MVP-202, D-280): one conversation per file and portal account. Bodies are plain text (shown as
 * written, never rendered as HTML), at most 4000 characters.
 */

export const PORTAL_MESSAGE_MAX_LENGTH = 4000;

/** `POST /portal/files/:id/messages` and `POST /cases/:id/portal-threads/:threadId/messages`. */
export const SendPortalMessageSchema = z.object({
  body: longText(PORTAL_MESSAGE_MAX_LENGTH).pipe(z.string().min(1, 'validation.required')),
});
export type SendPortalMessageRequest = z.infer<typeof SendPortalMessageSchema>;

/** A page of a conversation, newest first (api-conventions.md): `cursor` is the last id of the previous page. */
export const PortalMessageQuerySchema = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
export type PortalMessageQuery = z.infer<typeof PortalMessageQuerySchema>;

/** Who wrote a message: someone of the office, or the client on the portal. */
export const PORTAL_MESSAGE_SIDES = ['OFFICE', 'CLIENT'] as const;

/** A message as the client sees it: the office side is named by the person who wrote. `readAt` = read by the other side. */
export const PortalMessageSchema = z.object({
  id: z.uuid(),
  body: z.string(),
  side: z.enum(PORTAL_MESSAGE_SIDES),
  senderName: z.string(),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
});
export type PortalMessage = z.infer<typeof PortalMessageSchema>;

/** `GET /portal/files/:id/messages`: the client's conversation on the file; `thread` is null until the first message. */
export const PortalConversationSchema = z.object({
  thread: z.object({ id: z.uuid(), status: z.enum(PORTAL_THREAD_STATUSES) }).nullable(),
  items: z.array(PortalMessageSchema),
  /** Pass as `cursor` for the next (older) page; null on the last page. */
  nextCursor: z.uuid().nullable(),
});
export type PortalConversation = z.infer<typeof PortalConversationSchema>;

/** `GET /portal/messages/unread-count`: office messages the client has not read yet, over every office. */
export const PortalUnreadCountSchema = z.object({ count: z.number().int().min(0) });
export type PortalUnreadCount = z.infer<typeof PortalUnreadCountSchema>;

/** `GET /cases/:id/portal-threads`: the file's conversations with its clients' portal accounts. */
export const PortalThreadSummarySchema = z.object({
  id: z.uuid(),
  clientId: z.uuid(),
  clientName: z.string(),
  /** The portal account's name (a contact person of a company client, or the client themself). */
  accountName: z.string(),
  status: z.enum(PORTAL_THREAD_STATUSES),
  lastMessageAt: z.iso.datetime(),
  /** Client messages nobody in the office has read yet. */
  unreadCount: z.number().int().min(0),
  closedAt: z.iso.datetime().nullable(),
});
export type PortalThreadSummary = z.infer<typeof PortalThreadSummarySchema>;

/** `GET /cases/:id/portal-threads/:threadId/messages`: one conversation as the office sees it. */
export const OfficePortalConversationSchema = z.object({
  thread: PortalThreadSummarySchema,
  items: z.array(PortalMessageSchema),
  nextCursor: z.uuid().nullable(),
});
export type OfficePortalConversation = z.infer<typeof OfficePortalConversationSchema>;

/** `POST …/read`: how many messages were marked read. */
export const PortalReadResultSchema = z.object({ count: z.number().int().min(0) });
export type PortalReadResult = z.infer<typeof PortalReadResultSchema>;
