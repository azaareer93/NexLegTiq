import type { PortalMessage } from '@nexlegtiq/shared-contracts';
import { PORTAL_MESSAGE_MAX_LENGTH } from '@nexlegtiq/shared-contracts';
import { LoadingSkeleton } from '@nexlegtiq/shared-ui';
import { MessageComposer, MessageList, useOutbox } from '@nexlegtiq/shared-ui/messages';
import type { ChatMessage } from '@nexlegtiq/shared-ui/messages';
import { Alert, Button, Flex } from 'antd';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { useConversation, useMarkRead, useSendMessage } from './use-messages';
import { LoadFailed } from '../files/components/ListStates';

const toChat = (message: PortalMessage): ChatMessage => ({
  ...message,
  mine: message.side === 'CLIENT',
});

/**
 * The client's conversation with the office on this file (D-280): oldest first, older pages on demand, an optimistic
 * composer, and the office's messages marked read once shown. A closed conversation can only be read.
 */
export function MessagesTab({ fileId }: { readonly fileId: string }): React.JSX.Element {
  const { t } = useTranslation();
  const conversation = useConversation(fileId);
  const send = useSendMessage(fileId);
  const markRead = useMarkRead(fileId);
  const outbox = useOutbox((body) => send.mutateAsync(body));
  const pages = conversation.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const unread = items.some((message) => message.side === 'OFFICE' && !message.readAt);
  const { mutate: read, isPending: reading } = markRead;
  useEffect(() => {
    if (unread && !reading) read();
  }, [unread, reading, read]);

  if (conversation.isError) {
    return <LoadFailed error={conversation.error} onRetry={() => void conversation.refetch()} />;
  }
  if (!conversation.data) return <LoadingSkeleton />;
  const closed = pages[0]?.thread?.status === 'CLOSED';
  const messages: ChatMessage[] = [
    ...[...items].reverse().map(toChat),
    ...outbox.pending.map((item) => ({ ...item, mine: true, senderName: '', readAt: null })),
  ];
  return (
    <Flex vertical gap={12} data-testid="portal-messages">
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
      <MessageList
        messages={messages}
        onRetry={outbox.retry}
        emptyText={t('portal.messages.empty')}
      />
      {closed ? (
        <Alert
          type="info"
          showIcon
          title={t('common.messages.closed')}
          data-testid="messages-closed"
        />
      ) : (
        <MessageComposer onSend={outbox.submit} maxLength={PORTAL_MESSAGE_MAX_LENGTH} />
      )}
    </Flex>
  );
}
