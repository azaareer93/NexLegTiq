import { PaperClipOutlined } from '@ant-design/icons';
import type { IngestedEmail } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import {
  EmptyState,
  ErrorState,
  isApiError,
  LoadingSkeleton,
  useCan,
  useFormat,
} from '@nexlegtiq/shared-ui';
import { Alert, Button, Card, Drawer, Flex, List, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { EmailAddressCard } from './EmailAddressCard';
import { EmailView, Sender, Subject } from './EmailView';
import { useCorrespondence, useEmail, useQuarantine } from './use-correspondence';
import { DocumentPreviewDrawer } from '../documents/preview/DocumentPreviewDrawer';

/** For the OM: held emails addressed to this file wait in the quarantine (D-300). */
function HeldForFile({ fileId }: { readonly fileId: string }): React.JSX.Element | null {
  const { t } = useTranslation();
  const isManager = useCan('manage:office');
  const held = useQuarantine(isManager).data?.filter((email) => email.file?.id === fileId) ?? [];
  if (!isManager || held.length === 0) return null;
  return (
    <Alert
      type="warning"
      showIcon
      title={t('cases.correspondence.heldForFile')}
      action={
        <Link to="/settings/email-quarantine">
          <Button size="small" data-testid="email-held-review">
            {t('cases.correspondence.reviewHeld')}
          </Button>
        </Link>
      }
      data-testid="email-held-for-file"
    />
  );
}

function EmailRow({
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
      data-testid={`email-${email.id}`}
      actions={[
        <Button
          key="open"
          size="small"
          onClick={() => onOpen(email.id)}
          data-testid={`email-open-${email.id}`}
        >
          {t('cases.correspondence.open')}
        </Button>,
      ]}
    >
      <List.Item.Meta
        title={
          <Flex gap={6} align="center" wrap>
            <Subject email={email} />
            {email.attachments.length > 0 ? (
              <Typography.Text type="secondary">
                <PaperClipOutlined aria-label={t('cases.correspondence.attachments')} />{' '}
                {format.number(email.attachments.length)}
              </Typography.Text>
            ) : null}
          </Flex>
        }
        description={
          <Flex gap={8} wrap>
            <Sender email={email} />
            <span aria-hidden>·</span>
            <span>{format.dateTime(email.receivedAt)}</span>
          </Flex>
        }
      />
    </List.Item>
  );
}

/** The file's correspondence (MVP-199, D-300): its address, then the emails taken in, newest first. */
export function CorrespondenceTab({ fileId }: { readonly fileId: string }): React.JSX.Element {
  const { t } = useTranslation();
  const emails = useCorrespondence(fileId);
  const [opened, setOpened] = useState<string | null>(null);
  const [document, setDocument] = useState<string | null>(null);
  const detail = useEmail(fileId, opened);

  const body = () => {
    if (emails.isError) {
      const { error } = emails;
      return (
        <ErrorState
          code={isApiError(error) && isErrorCode(error.code) ? error.code : undefined}
          requestId={isApiError(error) ? error.requestId : undefined}
          onRetry={() => void emails.refetch()}
        />
      );
    }
    if (emails.isPending) return <LoadingSkeleton rows={3} />;
    if (emails.data.length === 0) {
      return <EmptyState title={t('cases.correspondence.empty')} />;
    }
    return (
      <List
        dataSource={emails.data}
        rowKey="id"
        renderItem={(email) => <EmailRow email={email} onOpen={setOpened} />}
        data-testid="email-list"
      />
    );
  };

  return (
    <Flex vertical gap={16} data-testid="correspondence">
      <EmailAddressCard fileId={fileId} />
      <HeldForFile fileId={fileId} />
      <Card title={t('cases.correspondence.title')}>{body()}</Card>
      <Drawer
        open={opened !== null}
        onClose={() => setOpened(null)}
        size="large"
        title={detail.data ? <Subject email={detail.data} /> : t('cases.correspondence.title')}
        data-testid="email-drawer"
      >
        {detail.isError ? <ErrorState onRetry={() => void detail.refetch()} /> : null}
        {detail.data ? <EmailView email={detail.data} onOpenDocument={setDocument} /> : null}
        {detail.isPending && opened ? <LoadingSkeleton rows={4} /> : null}
      </Drawer>
      {document ? (
        <DocumentPreviewDrawer
          fileId={fileId}
          documentId={document}
          canUpload={false}
          onClose={() => setDocument(null)}
        />
      ) : null}
    </Flex>
  );
}
