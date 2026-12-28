import { MailOutlined, SyncOutlined } from '@ant-design/icons';
import { ConfirmModal, Ltr, useApiErrorHandler, useFormat } from '@nexlegtiq/shared-ui';
import { Alert, App, Button, Card, Flex, Skeleton, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useEmailAddress, useRotateEmailAddress } from './use-correspondence';

/**
 * The file's inbound address (MVP-199, D-300): copy it to forward mail to the file; the OM may replace it (asked first:
 * the old one stops at once). While the deployment has intake off, a short note instead.
 */
export function EmailAddressCard({
  fileId,
}: {
  readonly fileId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const format = useFormat();
  const address = useEmailAddress(fileId);
  const rotate = useRotateEmailAddress(fileId);
  const [confirming, setConfirming] = useState(false);

  if (address.isPending) return <Skeleton active paragraph={{ rows: 1 }} />;
  if (address.isError) return null;
  const { data } = address;
  if (!data.enabled || !data.address) {
    return (
      <Alert
        type="info"
        showIcon
        title={t('cases.correspondence.off')}
        data-testid="email-intake-off"
      />
    );
  }
  const copy = () =>
    void navigator.clipboard
      .writeText(data.address ?? '')
      .then(() => message.success(t('cases.correspondence.copied')))
      .catch(() => undefined);
  const confirmRotate = () =>
    rotate.mutate(undefined, {
      onSuccess: () => {
        setConfirming(false);
        void message.success(t('cases.correspondence.rotated'));
      },
      onError: (error) => {
        setConfirming(false);
        notify(error);
      },
    });

  return (
    <Card size="small" data-testid="email-address">
      <Flex vertical gap={8}>
        <Typography.Text strong>
          <MailOutlined aria-hidden /> {t('cases.correspondence.address')}
        </Typography.Text>
        <Flex gap={8} wrap align="center">
          <Typography.Text code data-testid="email-address-value">
            <Ltr>{data.address}</Ltr>
          </Typography.Text>
          <Button size="small" onClick={copy} data-testid="email-address-copy">
            {t('cases.correspondence.copy')}
          </Button>
          {data.canRotate ? (
            <Button
              size="small"
              icon={<SyncOutlined aria-hidden />}
              onClick={() => setConfirming(true)}
              data-testid="email-address-rotate"
            >
              {t('cases.correspondence.rotate')}
            </Button>
          ) : null}
        </Flex>
        <Typography.Text type="secondary">{t('cases.correspondence.intro')}</Typography.Text>
        <Typography.Text type="secondary">{t('cases.correspondence.senders')}</Typography.Text>
        {data.rotatedAt ? (
          <Typography.Text type="secondary">
            {t('cases.correspondence.rotatedOn', { date: format.date(data.rotatedAt) })}
          </Typography.Text>
        ) : null}
      </Flex>
      <ConfirmModal
        open={confirming}
        danger
        loading={rotate.isPending}
        title={t('cases.correspondence.rotateTitle')}
        confirmText={t('cases.correspondence.rotate')}
        onConfirm={confirmRotate}
        onCancel={() => setConfirming(false)}
      >
        {t('cases.correspondence.rotateBody')}
      </ConfirmModal>
    </Card>
  );
}
