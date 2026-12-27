import { CalendarOutlined } from '@ant-design/icons';
import type { CalendarFeed } from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, ConfirmModal, useApiErrorHandler, useFormat } from '@nexlegtiq/shared-ui';
import { Alert, Button, Card, Collapse, Flex, Switch, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  feedLinks,
  useCalendarFeed,
  useIssueCalendarFeed,
  useRevokeCalendarFeed,
  useUpdateCalendarFeed,
} from '../api/use-calendar-feed';

const APPS = ['google', 'outlook', 'apple'] as const;
const OPTIONS = ['includeTasks', 'includeClientNames'] as const;
type Option = (typeof OPTIONS)[number];
type Options = Readonly<Record<Option, boolean>>;

/**
 * Profile → Calendar (MVP-200, D-286): a private iCal link of my hearings (and task due dates) for Google, Outlook and
 * Apple calendars. The link is shown only right after it is made; afterwards it can only be replaced or turned off.
 */
export function CalendarFeedCard(): React.JSX.Element {
  const { t } = useTranslation();
  const feed = useCalendarFeed();
  return (
    <Card
      title={
        <Flex gap={8} align="center">
          <CalendarOutlined aria-hidden />
          {t('profile.calendar.title')}
        </Flex>
      }
      data-testid="profile-calendar"
    >
      <Typography.Paragraph type="secondary">{t('profile.calendar.hint')}</Typography.Paragraph>
      {feed.isError ? <ApiErrorAlert error={feed.error} /> : null}
      {feed.data ? <FeedBody feed={feed.data} /> : null}
    </Card>
  );
}

function FeedBody({ feed }: { readonly feed: CalendarFeed }): React.JSX.Element {
  const { t } = useTranslation();
  const { notify } = useApiErrorHandler();
  const issue = useIssueCalendarFeed();
  const revoke = useRevokeCalendarFeed();
  const [path, setPath] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'rotate' | 'revoke' | null>(null);
  // Before a feed exists the switches only choose what the new link will hold.
  const [draft, setDraft] = useState<Options>({
    includeTasks: feed.includeTasks,
    includeClientNames: feed.includeClientNames,
  });
  const options = feed.active ? feed : draft;

  const make = () =>
    issue.mutate(
      { includeTasks: options.includeTasks, includeClientNames: options.includeClientNames },
      {
        onSuccess: (issued) => setPath(issued.path),
        onError: notify,
        onSettled: () => setConfirm(null),
      },
    );
  const turnOff = () =>
    revoke.mutate(undefined, {
      onSuccess: () => setPath(null),
      onError: notify,
      onSettled: () => setConfirm(null),
    });

  return (
    <Flex vertical gap={12}>
      <FeedOptions
        active={feed.active}
        value={options}
        onDraft={(option, on) => setDraft((old) => ({ ...old, [option]: on }))}
      />
      {path ? <FeedLink path={path} /> : null}
      {feed.active && !path ? <FeedStatus lastFetchedAt={feed.lastFetchedAt} /> : null}
      <Flex gap={8} wrap>
        {feed.active ? (
          <>
            <Button onClick={() => setConfirm('rotate')} data-testid="calendar-feed-rotate">
              {t('profile.calendar.rotate')}
            </Button>
            <Button danger onClick={() => setConfirm('revoke')} data-testid="calendar-feed-revoke">
              {t('profile.calendar.revoke')}
            </Button>
          </>
        ) : (
          <Button
            type="primary"
            loading={issue.isPending}
            onClick={make}
            data-testid="calendar-feed-create"
          >
            {t('profile.calendar.create')}
          </Button>
        )}
      </Flex>
      {confirm ? (
        <ConfirmModal
          open
          title={t(`profile.calendar.${confirm}Title`)}
          danger={confirm === 'revoke'}
          loading={issue.isPending || revoke.isPending}
          onConfirm={confirm === 'revoke' ? turnOff : make}
          onCancel={() => setConfirm(null)}
        >
          {t(`profile.calendar.${confirm}Body`)}
        </ConfirmModal>
      ) : null}
    </Flex>
  );
}

function FeedStatus({
  lastFetchedAt,
}: {
  readonly lastFetchedAt: string | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  const format = useFormat();
  return (
    <Typography.Text data-testid="calendar-feed-status">
      {lastFetchedAt
        ? t('profile.calendar.activeFetched', { when: format.dateTime(lastFetchedAt) })
        : t('profile.calendar.activeNotFetched')}
    </Typography.Text>
  );
}

/** Each switch is saved at once while a feed exists; before that it sets what the new link will hold. */
function FeedOptions({
  active,
  value,
  onDraft,
}: {
  readonly active: boolean;
  readonly value: Options;
  readonly onDraft: (option: Option, on: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { notify } = useApiErrorHandler();
  const update = useUpdateCalendarFeed();
  const set = (option: Option, on: boolean) =>
    active ? update.mutate({ [option]: on }, { onError: notify }) : onDraft(option, on);
  return (
    <Flex vertical gap={8}>
      {OPTIONS.map((option) => (
        <Flex key={option} gap={8} align="center">
          <Switch
            checked={value[option]}
            disabled={update.isPending}
            onChange={(on) => set(option, on)}
            aria-label={t(`profile.calendar.${option}`)}
            data-testid={`calendar-feed-${option}`}
          />
          <Typography.Text>{t(`profile.calendar.${option}`)}</Typography.Text>
        </Flex>
      ))}
    </Flex>
  );
}

/** The link, right after it is made: copy it, open it in a calendar app, or follow the steps of each app. */
function FeedLink({ path }: { readonly path: string }): React.JSX.Element {
  const { t } = useTranslation();
  const links = feedLinks(path);
  return (
    <Alert
      type="success"
      showIcon
      data-testid="calendar-feed-link"
      title={t('profile.calendar.linkTitle')}
      description={
        <Flex vertical gap={8}>
          <Typography.Text type="secondary">{t('profile.calendar.linkOnce')}</Typography.Text>
          {/* A URL is left-to-right in either language. */}
          <Typography.Paragraph copyable={{ text: links.https }} style={{ marginBlockEnd: 0 }}>
            <bdi dir="ltr" data-testid="calendar-feed-url">
              {links.https}
            </bdi>
          </Typography.Paragraph>
          <Button href={links.webcal} data-testid="calendar-feed-open">
            {t('profile.calendar.openInApp')}
          </Button>
          <Collapse
            size="small"
            items={APPS.map((app) => ({
              key: app,
              label: t(`profile.calendar.apps.${app}.title`),
              children: (
                <Typography.Paragraph>
                  {t(`profile.calendar.apps.${app}.steps`)}
                </Typography.Paragraph>
              ),
            }))}
          />
        </Flex>
      }
    />
  );
}
