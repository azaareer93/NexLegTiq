import {
  OfficePortalConversationSchema,
  PortalConversationSchema,
  PortalMessageSchema,
  PortalReadResultSchema,
  PortalThreadSummarySchema,
  PortalUnreadCountSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  OfficePortalConversation,
  PortalConversation,
  PortalMessage,
  PortalReadResult,
  PortalThreadSummary,
  PortalUnreadCount,
} from '@nexlegtiq/shared-contracts';

import type { ApiClient } from './api-client.js';

const id = encodeURIComponent;
const page = (cursor?: string) => (cursor ? { cursor } : undefined);

/** The client's conversation with the office on each file (D-280), from the portal. */
export function portalMessagesApi(client: ApiClient) {
  const messages = (fileId: string) => `portal/files/${id(fileId)}/messages`;
  return {
    /** Newest first; `cursor` = the previous page's `nextCursor` for older messages. */
    conversation: (
      fileId: string,
      cursor?: string,
      signal?: AbortSignal,
    ): Promise<PortalConversation> =>
      client.request(
        { method: 'GET', path: messages(fileId), query: page(cursor), signal },
        PortalConversationSchema,
      ),
    send: (fileId: string, body: string): Promise<PortalMessage> =>
      client.request(
        { method: 'POST', path: messages(fileId), body: { body } },
        PortalMessageSchema,
      ),
    markRead: (fileId: string): Promise<PortalReadResult> =>
      client.request({ method: 'POST', path: `${messages(fileId)}/read` }, PortalReadResultSchema),
    unreadCount: (signal?: AbortSignal): Promise<PortalUnreadCount> =>
      client.request(
        { method: 'GET', path: 'portal/messages/unread-count', signal },
        PortalUnreadCountSchema,
      ),
  };
}

/** A file's conversations with its clients' portal accounts (D-280), from the office app (`message:portal`). */
export function portalThreadsApi(client: ApiClient) {
  const threads = (fileId: string) => `cases/${id(fileId)}/portal-threads`;
  const thread = (fileId: string, threadId: string) => `${threads(fileId)}/${id(threadId)}`;
  return {
    threads: (fileId: string, signal?: AbortSignal): Promise<PortalThreadSummary[]> =>
      client.request(
        { method: 'GET', path: threads(fileId), signal },
        PortalThreadSummarySchema.array(),
      ),
    conversation: (
      fileId: string,
      threadId: string,
      cursor?: string,
      signal?: AbortSignal,
    ): Promise<OfficePortalConversation> =>
      client.request(
        {
          method: 'GET',
          path: `${thread(fileId, threadId)}/messages`,
          query: page(cursor),
          signal,
        },
        OfficePortalConversationSchema,
      ),
    send: (fileId: string, threadId: string, body: string): Promise<PortalMessage> =>
      client.request(
        { method: 'POST', path: `${thread(fileId, threadId)}/messages`, body: { body } },
        PortalMessageSchema,
      ),
    markRead: (fileId: string, threadId: string): Promise<PortalReadResult> =>
      client.request(
        { method: 'POST', path: `${thread(fileId, threadId)}/read` },
        PortalReadResultSchema,
      ),
  };
}
