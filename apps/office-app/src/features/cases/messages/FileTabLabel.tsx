import { Badge, Flex } from 'antd';
import { useTranslation } from 'react-i18next';

import { usePortalThreads } from './use-portal-threads';
import type { FileTab } from '../file-page';

/** The client messages tab shows how many client messages nobody in the office has read yet. */
function MessagesLabel({ fileId }: { readonly fileId: string }) {
  const { t } = useTranslation();
  const unread = (usePortalThreads(fileId).data ?? []).reduce(
    (sum, thread) => sum + thread.unreadCount,
    0,
  );
  return (
    <Flex component="span" gap={6} align="center">
      {t('cases.file.tabs.messages')}
      {unread > 0 ? (
        <Badge
          count={unread}
          aria-label={t('cases.messages.unread', { count: unread })}
          data-testid="tab-messages-unread"
        />
      ) : null}
    </Flex>
  );
}

/** A tab's label on the file page. */
export function FileTabLabel({
  fileId,
  tab,
}: {
  readonly fileId: string;
  readonly tab: FileTab;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <span data-testid={`tab-${tab}`}>
      {tab === 'messages' ? <MessagesLabel fileId={fileId} /> : t(`cases.file.tabs.${tab}`)}
    </span>
  );
}
