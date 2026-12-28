import { MailOutlined } from '@ant-design/icons';
import { Badge, Button, Card, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useQuarantine } from '../../cases';

/** Settings → the held emails (D-300); only shown once there is something to review or intake ever held one. */
export function EmailQuarantineLink(): React.JSX.Element | null {
  const { t } = useTranslation();
  const held = useQuarantine().data;
  if (!held || held.length === 0) return null;
  return (
    <Card title={t('settings.emailQuarantine.title')} data-testid="settings-email-quarantine">
      <Typography.Paragraph type="secondary">
        {t('settings.emailQuarantine.hint')}
      </Typography.Paragraph>
      <Link to="/settings/email-quarantine">
        <Badge count={held.length}>
          <Button icon={<MailOutlined aria-hidden />} data-testid="settings-email-quarantine-open">
            {t('settings.emailQuarantine.open')}
          </Button>
        </Badge>
      </Link>
    </Card>
  );
}
