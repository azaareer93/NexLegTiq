import { ApiErrorAlert } from '@nexlegtiq/shared-ui';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Flex } from 'antd';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { aiKeys, useAiJob } from './use-ai';

/**
 * A queued AI job of a card (D-179, D-299): a status line while it runs, its error with a way back once it failed.
 * `onDone` comes only once the summaries are reloaded, so the card never shows its button before the result.
 */
export function AiJobPending({
  jobId,
  onDone,
  label,
  testId,
}: {
  readonly jobId: string;
  readonly onDone: () => void;
  /** The status line while the job runs. */
  readonly label: string;
  /** Prefix of the test ids: `{testId}-pending`, `{testId}-retry`. */
  readonly testId: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data } = useAiJob(jobId);
  const status = data?.status;
  useEffect(() => {
    if (status !== 'SUCCEEDED') return;
    void queryClient.invalidateQueries({ queryKey: aiKeys.summariesAll }).then(onDone);
  }, [status, queryClient, onDone]);
  if (status === 'FAILED') {
    return (
      <Flex vertical gap={8}>
        <ApiErrorAlert error={{ code: data?.errorCode ?? 'SYS-001' }} />
        <Button
          onClick={onDone}
          style={{ alignSelf: 'flex-start' }}
          data-testid={`${testId}-retry`}
        >
          {t('aiSummary.failed.dismiss')}
        </Button>
      </Flex>
    );
  }
  return (
    <span role="status" data-testid={`${testId}-pending`}>
      {label}
    </span>
  );
}
