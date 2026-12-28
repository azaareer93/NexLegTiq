import type { IngestedEmail, IngestedEmailDetail } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import {
  Bdi,
  ConfirmModal,
  EmptyState,
  ErrorState,
  isApiError,
  LoadingSkeleton,
  Ltr,
  PageHeader,
  StatusTag,
  useApiErrorHandler,
  useFormat,
} from '@nexlegtiq/shared-ui';
import { App, Button, Card, Drawer, Flex, List, Space, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import {
  EmailView,
  Sender,
  Subject,
  useHeldEmail,
  useQuarantine,
  useQuarantineActions,
} from '../../cases';

/** Accept and drop, for the opened email; drop asks first (its content goes for good). */
function ReviewActions({
  email,
  onDone,
}: {
  readonly email: IngestedEmail;
  readonly onDone: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const { accept, drop } = useQuarantineActions();
  const [confirmDrop, setConfirmDrop] = useState(false);
  const done = (text: string) => {
    void message.success(text);
    onDone();
  };
  return (
    <Space>
      <Button
        type="primary"
        loading={accept.isPending}
        onClick={() =>
          accept.mutate(email.id, {
            onSuccess: () => done(t('settings.emailQuarantine.accepted')),
            onError: notify,
          })
        }
        data-testid="quarantine-accept"
      >
        {t('settings.emailQuarantine.accept')}
      </Button>
      <Button danger onClick={() => setConfirmDrop(true)} data-testid="quarantine-drop">
        {t('settings.emailQuarantine.drop')}
      </Button>
      <ConfirmModal
        open={confirmDrop}
        danger
        loading={drop.isPending}
        title={t('settings.emailQuarantine.dropTitle')}
        confirmText={t('settings.emailQuarantine.drop')}
        onCancel={() => setConfirmDrop(false)}
        onConfirm={() =>
          drop.mutate(email.id, {
            onSuccess: () => {
              setConfirmDrop(false);
              done(t('settings.emailQuarantine.dropped'));
            },
            onError: (error) => {
              setConfirmDrop(false);
              notify(error);
            },
          })
        }
      >
        {t('settings.emailQuarantine.dropBody')}
      </ConfirmModal>
    </Space>
  );
}

function HeldRow({
  email,
  onOpen,
}: {
  readonly email: IngestedEmail;
  readonly onOpen: (id: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <List.Item
      data-testid={`held-${email.id}`}
      actions={[
        <Button
          key="read"
          size="small"
          onClick={() => onOpen(email.id)}
          data-testid={`held-open-${email.id}`}
        >
          {t('settings.emailQuarantine.read')}
        </Button>,
      ]}
    >
      <List.Item.Meta
        title={<Subject email={email} />}
        description={
          <Flex vertical gap={4}>
            <Flex gap={8} wrap>
              <Sender email={email} />
              <span aria-hidden>·</span>
              <span>{format.dateTime(email.receivedAt)}</span>
            </Flex>
            {email.file ? (
              <Link to={`/cases/${email.file.id}?tab=correspondence`}>
                <Ltr>{email.file.fileNumber}</Ltr> · <Bdi>{email.file.title}</Bdi>
              </Link>
            ) : null}
            {email.quarantineReason ? (
              <span>
                <StatusTag tone="warning">
                  {t(`enums.emailQuarantineReason.${email.quarantineReason}`)}
                </StatusTag>
              </span>
            ) : null}
          </Flex>
        }
      />
    </List.Item>
  );
}

/** The held emails, newest first, or why there are none. */
function HeldList({ onOpen }: { readonly onOpen: (id: string) => void }): React.JSX.Element {
  const { t } = useTranslation();
  const held = useQuarantine();
  if (held.isError) {
    const { error } = held;
    return (
      <ErrorState
        code={isApiError(error) && isErrorCode(error.code) ? error.code : undefined}
        requestId={isApiError(error) ? error.requestId : undefined}
        onRetry={() => void held.refetch()}
      />
    );
  }
  if (held.isPending) return <LoadingSkeleton rows={4} />;
  if (held.data.length === 0) return <EmptyState title={t('settings.emailQuarantine.empty')} />;
  return (
    <List
      dataSource={held.data}
      rowKey="id"
      renderItem={(email) => <HeldRow email={email} onOpen={onOpen} />}
      data-testid="quarantine-list"
    />
  );
}

/** What the OM weighs before accepting: why it was held, whether the sender's domain checked out, spam. */
function HeldDetail({ email }: { readonly email: IngestedEmailDetail }): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Flex vertical gap={12}>
      <Space wrap>
        {email.quarantineReason ? (
          <StatusTag tone="warning">
            {t(`enums.emailQuarantineReason.${email.quarantineReason}`)}
          </StatusTag>
        ) : null}
        <StatusTag tone={email.senderVerified ? 'success' : 'neutral'}>
          {t(
            email.senderVerified
              ? 'settings.emailQuarantine.verified'
              : 'settings.emailQuarantine.notVerified',
          )}
        </StatusTag>
        {email.spamFlagged ? (
          <StatusTag tone="error">{t('settings.emailQuarantine.spam')}</StatusTag>
        ) : null}
      </Space>
      <EmailView email={email} />
    </Flex>
  );
}

/**
 * `/settings/email-quarantine` (`manage:office`, MVP-199, D-300): emails sent to a file address by someone who is not an
 * office user (or could not be verified), for the OM to read, accept into their file or drop.
 */
export function EmailQuarantinePage(): React.JSX.Element {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<string | null>(null);
  const detail = useHeldEmail(opened);

  return (
    <Flex vertical gap={16} component="section" data-testid="page-email-quarantine">
      <PageHeader title={t('settings.emailQuarantine.title')} />
      <Typography.Paragraph type="secondary">
        {t('settings.emailQuarantine.hint')}
      </Typography.Paragraph>
      <Card>
        <HeldList onOpen={setOpened} />
      </Card>
      <Drawer
        open={opened !== null}
        onClose={() => setOpened(null)}
        size="large"
        title={detail.data ? <Subject email={detail.data} /> : t('settings.emailQuarantine.title')}
        extra={
          detail.data ? <ReviewActions email={detail.data} onDone={() => setOpened(null)} /> : null
        }
        data-testid="quarantine-drawer"
      >
        {detail.isError ? <ErrorState onRetry={() => void detail.refetch()} /> : null}
        {detail.isPending && opened ? <LoadingSkeleton rows={4} /> : null}
        {detail.data ? <HeldDetail email={detail.data} /> : null}
      </Drawer>
    </Flex>
  );
}
