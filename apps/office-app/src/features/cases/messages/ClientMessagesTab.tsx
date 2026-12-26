import type { PortalMessage, PortalThreadSummary } from '@nexlegtiq/shared-contracts';
import { PORTAL_MESSAGE_MAX_LENGTH } from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, EmptyState, LoadingSkeleton } from '@nexlegtiq/shared-ui';
import { MessageComposer, MessageList, useOutbox } from '@nexlegtiq/shared-ui/messages';
import type { ChatMessage } from '@nexlegtiq/shared-ui/messages';
import { Alert, Badge, Button, Card, Flex, Segmented, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  useMarkThreadRead,
  usePortalConversation,
  usePortalThreads,
  useReplyToClient,
} from './use-portal-threads';

const toChat = (message: PortalMessage): ChatMessage => ({
  ...message,
  mine: message.side === 'OFFICE',
});

/** Who the conversation is with: the client, and the portal account when it is someone else (a company's contact). */
function ThreadName({ thread }: { readonly thread: PortalThreadSummary }) {
  const other = thread.accountName !== thread.clientName ? thread.accountName : null;
  return (
    <Flex component="span" gap={6} align="center">
      <bdi>{thread.clientName}</bdi>
      {other ? (
        <Typography.Text type="secondary">
          <bdi>{other}</bdi>
        </Typography.Text>
      ) : null}
      {thread.unreadCount > 0 ? <Badge count={thread.unreadCount} /> : null}
    </Flex>
  );
}

/** One conversation: older pages on demand, the client's messages marked read once shown, an optimistic reply. */
function Conversation({
  fileId,
  thread,
  canReply,
}: {
  readonly fileId: string;
  readonly thread: PortalThreadSummary;
  readonly canReply: boolean;
}) {
  const { t } = useTranslation();
  const conversation = usePortalConversation(fileId, thread.id);
  const reply = useReplyToClient(fileId, thread.id);
  const { mutate: markRead, isPending: reading } = useMarkThreadRead(fileId, thread.id);
  const outbox = useOutbox(async (body) => {
    await reply.mutateAsync(body);
    await conversation.refetch();
  });
  const items = (conversation.data?.pages ?? []).flatMap((page) => page.items);
  const unread = items.some((message) => message.side === 'CLIENT' && !message.readAt);
  useEffect(() => {
    if (unread && !reading) markRead();
  }, [unread, reading, markRead]);
  if (conversation.isError) return <ApiErrorAlert error={conversation.error} />;
  if (!conversation.data) return <LoadingSkeleton rows={4} />;
  const messages: ChatMessage[] = [
    ...[...items].reverse().map(toChat),
    ...outbox.pending.map((item) => ({ ...item, mine: true, senderName: '', readAt: null })),
  ];
  const closed = thread.status === 'CLOSED';
  return (
    <Flex vertical gap={12} data-testid={`portal-thread-${thread.id}`}>
      {conversation.hasNextPage ? (
        <Button
          onClick={() => void conversation.fetchNextPage()}
          loading={conversation.isFetchingNextPage}
          style={{ alignSelf: 'center' }}
          data-testid="messages-older"
        >
          {t('common.messages.loadOlder')}
        </Button>
      ) : null}
      <MessageList messages={messages} onRetry={outbox.retry} />
      {closed ? (
        <Alert
          type="info"
          showIcon
          title={t('common.messages.closed')}
          data-testid="messages-closed"
        />
      ) : null}
      {!closed && canReply ? (
        <MessageComposer onSend={outbox.submit} maxLength={PORTAL_MESSAGE_MAX_LENGTH} />
      ) : null}
    </Flex>
  );
}

/**
 * The Client messages tab of a file (D-280, D-288): one conversation per client portal account, the newest first; the
 * office answers here (it does not start conversations). The tab itself needs `message:portal`.
 */
export function ClientMessagesTab({
  fileId,
  archived,
}: {
  readonly fileId: string;
  readonly archived: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const threads = usePortalThreads(fileId);
  const [picked, setPicked] = useState<string | null>(null);
  if (threads.isError) return <ApiErrorAlert error={threads.error} />;
  if (!threads.data) return <LoadingSkeleton rows={4} />;
  const list = threads.data;
  if (list.length === 0) {
    return (
      <EmptyState title={t('cases.messages.empty')} description={t('cases.messages.emptyHint')} />
    );
  }
  const current = list.find((thread) => thread.id === picked) ?? list[0];
  return (
    <Card data-testid="client-messages">
      <Flex vertical gap={12}>
        {list.length > 1 ? (
          <Segmented
            value={current?.id}
            onChange={(value) => setPicked(String(value))}
            options={list.map((thread) => ({
              value: thread.id,
              label: <ThreadName thread={thread} />,
            }))}
            data-testid="portal-threads"
          />
        ) : current ? (
          <Typography.Text strong>
            <ThreadName thread={current} />
          </Typography.Text>
        ) : null}
        {current ? (
          <Conversation key={current.id} fileId={fileId} thread={current} canReply={!archived} />
        ) : null}
      </Flex>
    </Card>
  );
}
