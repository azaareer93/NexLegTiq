import { SendOutlined } from '@ant-design/icons';
import { Button, Flex, Input, Typography } from 'antd';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useFormat } from '../Format/Format';

/** One message as a conversation shows it; `mine` = written by the side looking at it. */
export interface ChatMessage {
  readonly id: string;
  readonly body: string;
  readonly mine: boolean;
  readonly senderName: string;
  readonly createdAt: string;
  /** When the other side read it (only shown on one's own messages). */
  readonly readAt: string | null;
  /** A message still on its way, or one whose send failed (optimistic send). */
  readonly state?: 'sending' | 'failed';
}

function MessageStatus({
  message,
  onRetry,
}: {
  readonly message: ChatMessage;
  readonly onRetry?: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (message.state === 'sending') return <span>{t('common.messages.sending')}</span>;
  if (message.state === 'failed') {
    return (
      <Flex gap={4} align="center" component="span">
        <Typography.Text type="danger">{t('common.messages.failed')}</Typography.Text>
        {onRetry ? (
          <Button
            size="small"
            type="link"
            onClick={() => onRetry(message.id)}
            data-testid={`message-retry-${message.id}`}
          >
            {t('common.messages.retry')}
          </Button>
        ) : null}
      </Flex>
    );
  }
  return <span>{t(message.readAt ? 'common.messages.read' : 'common.messages.sent')}</span>;
}

/** A bubble: one's own at the end of the line (start in RTL mirrors by itself), the other side's at the start. */
function Bubble({
  message,
  onRetry,
}: {
  readonly message: ChatMessage;
  readonly onRetry?: (id: string) => void;
}) {
  const format = useFormat();
  return (
    <Flex justify={message.mine ? 'end' : 'start'} data-testid={`message-${message.id}`}>
      <Flex
        vertical
        gap={2}
        style={{
          maxInlineSize: '80%',
          paddingBlock: 8,
          paddingInline: 12,
          borderRadius: 12,
          background: message.mine
            ? 'var(--ant-color-primary-bg)'
            : 'var(--ant-color-fill-tertiary)',
        }}
      >
        {message.mine ? null : <Typography.Text strong>{message.senderName}</Typography.Text>}
        {/* Plain text as written, never HTML; `dir="auto"` keeps an English line readable in an Arabic page. */}
        <Typography.Text dir="auto" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {message.body}
        </Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          <Flex gap={8} component="span" wrap>
            <time dateTime={message.createdAt}>{format.dateTime(message.createdAt)}</time>
            {message.mine ? <MessageStatus message={message} onRetry={onRetry} /> : null}
          </Flex>
        </Typography.Text>
      </Flex>
    </Flex>
  );
}

/** A conversation, oldest first; `onRetry` resends a failed message of one's own. */
export function MessageList({
  messages,
  onRetry,
  emptyText,
}: {
  readonly messages: readonly ChatMessage[];
  readonly onRetry?: (id: string) => void;
  readonly emptyText?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Flex
      vertical
      gap={8}
      role="log"
      aria-label={t('common.messages.label')}
      data-testid="message-list"
    >
      {messages.length === 0 ? (
        <Typography.Text type="secondary">
          {emptyText ?? t('common.messages.empty')}
        </Typography.Text>
      ) : (
        messages.map((message) => <Bubble key={message.id} message={message} onRetry={onRetry} />)
      )}
    </Flex>
  );
}

/** Writes a message: Ctrl/⌘+Enter or the button sends; blank text is not sent. */
export function MessageComposer({
  onSend,
  disabled = false,
  maxLength = 4000,
}: {
  readonly onSend: (body: string) => void;
  readonly disabled?: boolean;
  readonly maxLength?: number;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [body, setBody] = useState('');
  const send = () => {
    const text = body.trim();
    if (!text || disabled) return;
    onSend(text);
    setBody('');
  };
  return (
    <Flex gap={8} align="end" data-testid="message-composer">
      <Input.TextArea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            send();
          }
        }}
        autoSize={{ minRows: 1, maxRows: 6 }}
        maxLength={maxLength}
        disabled={disabled}
        placeholder={t('common.messages.placeholder')}
        aria-label={t('common.messages.placeholder')}
        data-testid="message-input"
      />
      <Button
        type="primary"
        icon={<SendOutlined aria-hidden />}
        onClick={send}
        disabled={disabled || body.trim() === ''}
        data-testid="message-send"
      >
        {t('common.messages.send')}
      </Button>
    </Flex>
  );
}

interface Outgoing {
  readonly id: string;
  readonly body: string;
  readonly createdAt: string;
  readonly state: 'sending' | 'failed';
}

/**
 * Optimistic send: a message shows at once as "sending", disappears once the server has it (the caller refetches the
 * conversation in `send`), and stays as "failed" with a retry when the call fails.
 */
export function useOutbox(send: (body: string) => Promise<unknown>): {
  readonly pending: readonly Outgoing[];
  readonly submit: (body: string) => void;
  readonly retry: (id: string) => void;
} {
  const [pending, setPending] = useState<readonly Outgoing[]>([]);
  const counter = useRef(0);
  const attempt = useCallback(
    (id: string, body: string) => {
      setPending((list) =>
        list.map((item) => (item.id === id ? { ...item, state: 'sending' } : item)),
      );
      send(body).then(
        () => setPending((list) => list.filter((item) => item.id !== id)),
        () =>
          setPending((list) =>
            list.map((item) => (item.id === id ? { ...item, state: 'failed' } : item)),
          ),
      );
    },
    [send],
  );
  const submit = useCallback(
    (body: string) => {
      counter.current += 1;
      const id = `outgoing-${counter.current}`;
      setPending((list) => [
        ...list,
        { id, body, createdAt: new Date().toISOString(), state: 'sending' },
      ]);
      attempt(id, body);
    },
    [attempt],
  );
  const retry = useCallback(
    (id: string) => {
      const item = pending.find((entry) => entry.id === id);
      if (item) attempt(id, item.body);
    },
    [attempt, pending],
  );
  return { pending, submit, retry };
}
