import type { IngestedEmail, IngestedEmailDetail } from '@nexlegtiq/shared-contracts';
import { Bdi, Ltr, StatusTag, useFormat } from '@nexlegtiq/shared-ui';
import { Alert, Button, Descriptions, Flex, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { useSize } from '../documents/DocumentsTable';

/** "Name <address>", or the address alone; both isolated so an Arabic name and a Latin address never mix (bidi). */
export function Sender({ email }: { readonly email: IngestedEmail }): React.JSX.Element {
  return email.fromName ? (
    <span>
      <Bdi>{email.fromName}</Bdi> <Ltr>{`<${email.fromAddress}>`}</Ltr>
    </span>
  ) : (
    <Ltr>{email.fromAddress}</Ltr>
  );
}

export function Subject({ email }: { readonly email: IngestedEmail }): React.JSX.Element {
  const { t } = useTranslation();
  return email.subject ? <Bdi>{email.subject}</Bdi> : <>{t('cases.correspondence.noSubject')}</>;
}

/** The attachments: a link to the document once in the file, else what became of them. */
export function Attachments({
  email,
  onOpenDocument,
}: {
  readonly email: IngestedEmail;
  readonly onOpenDocument?: (documentId: string) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const size = useSize();
  if (email.attachments.length === 0) return null;
  return (
    <Flex vertical gap={4} data-testid="email-attachments">
      {email.attachments.map((attachment) => (
        <Flex key={attachment.id} gap={8} align="center" wrap>
          {attachment.documentId && onOpenDocument ? (
            <Button
              type="link"
              size="small"
              onClick={() => onOpenDocument(attachment.documentId ?? '')}
              data-testid={`email-attachment-${attachment.id}`}
            >
              <Bdi>{attachment.filename}</Bdi>
            </Button>
          ) : (
            <Bdi>{attachment.filename}</Bdi>
          )}
          <Typography.Text type="secondary">{size(attachment.sizeBytes)}</Typography.Text>
          {attachment.status === 'SKIPPED' ? (
            <StatusTag tone="neutral">
              {t('cases.correspondence.skipped', {
                reason: t(`cases.correspondence.skipReason.${attachment.skipReason ?? 'VAL-005'}`, {
                  defaultValue: t('enums.emailAttachmentStatus.SKIPPED'),
                }),
              })}
            </StatusTag>
          ) : null}
        </Flex>
      ))}
    </Flex>
  );
}

/** One email: its headers and its plain-text body (never HTML), or the note that it was removed after 90 days. */
export function EmailView({
  email,
  onOpenDocument,
}: {
  readonly email: IngestedEmailDetail;
  readonly onOpenDocument?: (documentId: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const format = useFormat();
  const list = (addresses: readonly string[]) => <Ltr>{addresses.join(', ')}</Ltr>;
  return (
    <Flex vertical gap={12} data-testid="email-view">
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'from',
            label: t('cases.correspondence.from'),
            children: <Sender email={email} />,
          },
          ...(email.toAddresses.length > 0
            ? [
                {
                  key: 'to',
                  label: t('cases.correspondence.to'),
                  children: list(email.toAddresses),
                },
              ]
            : []),
          ...(email.ccAddresses.length > 0
            ? [
                {
                  key: 'cc',
                  label: t('cases.correspondence.cc'),
                  children: list(email.ccAddresses),
                },
              ]
            : []),
          {
            key: 'subject',
            label: t('cases.correspondence.subject'),
            children: <Subject email={email} />,
          },
          {
            key: 'received',
            label: email.sentAt
              ? t('cases.correspondence.sent')
              : t('cases.correspondence.received'),
            children: format.dateTime(email.sentAt ?? email.receivedAt),
          },
        ]}
      />
      {email.bodyText === null ? (
        <Alert
          type="info"
          showIcon
          title={t('cases.correspondence.bodyRemoved')}
          data-testid="email-body-removed"
        />
      ) : (
        // Plain text only (D-300): React escapes it, and line breaks are kept by the style.
        <Typography.Paragraph
          dir="auto"
          style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginBlockEnd: 0 }}
          data-testid="email-body"
        >
          {email.bodyText}
        </Typography.Paragraph>
      )}
      <Attachments email={email} onOpenDocument={onOpenDocument} />
    </Flex>
  );
}
