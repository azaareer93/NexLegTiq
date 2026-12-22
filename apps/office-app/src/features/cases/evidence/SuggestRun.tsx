import { RobotOutlined } from '@ant-design/icons';
import { ApiErrorAlert, isApiError } from '@nexlegtiq/shared-ui';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Flex } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { evidenceKeys, useSuggestEvidence } from './use-evidence';
import { aiKeys, useAiJob } from '../../ai/use-ai';

/** The queued run: followed by `ai.job.*` events and, as the fallback, by polling. */
function PendingRun({
  jobId,
  fileId,
  onDone,
}: {
  readonly jobId: string;
  readonly fileId: string;
  readonly onDone: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data } = useAiJob(jobId);
  const status = data?.status;
  useEffect(() => {
    if (status !== 'SUCCEEDED') return;
    void queryClient.invalidateQueries({ queryKey: evidenceKeys.suggestions(fileId) }).then(onDone);
    void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
  }, [status, queryClient, onDone, fileId]);
  if (status === 'FAILED') {
    return (
      <Flex vertical gap={8} data-testid="evidence-failed">
        <Alert type="error" showIcon title={t('cases.evidence.failed')} />
        <ApiErrorAlert error={{ code: data?.errorCode ?? 'SYS-001' }} />
        <Button onClick={onDone} style={{ alignSelf: 'flex-start' }}>
          {t('cases.evidence.dismiss')}
        </Button>
      </Flex>
    );
  }
  return (
    <span role="status" aria-busy data-testid="evidence-pending">
      {t('cases.evidence.pending')}
    </span>
  );
}

/** Why the request was refused: the quota hint for AUTH-103 (D-144), else the localized error. */
function RequestError({ error }: { readonly error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  if (isApiError(error) && error.code === 'AUTH-103') {
    return (
      <Alert
        type="warning"
        showIcon
        title={t('aiSummary.quota.hint')}
        data-testid="evidence-quota"
      />
    );
  }
  return <ApiErrorAlert error={error} />;
}

/** "Suggest evidence" over all the file's claims, in the interface language, and its progress (D-281). */
export function SuggestRun({
  fileId,
  disabled,
  again,
  onAiOff,
}: {
  readonly fileId: string;
  readonly disabled: boolean;
  readonly again: boolean;
  readonly onAiOff: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const suggest = useSuggestEvidence(fileId);
  const [jobId, setJobId] = useState<string | null>(null);
  const clear = useCallback(() => setJobId(null), []);
  const run = () =>
    suggest.mutate(
      { language: i18n.language.startsWith('ar') ? 'AR' : 'EN' },
      {
        onSuccess: (answer) => setJobId(answer.jobId),
        onError: (error) => {
          if (isApiError(error) && error.code === 'AI-005') onAiOff();
        },
      },
    );
  if (jobId) return <PendingRun jobId={jobId} fileId={fileId} onDone={clear} />;
  return (
    <Flex vertical gap={8}>
      <Button
        icon={<RobotOutlined />}
        type={again ? 'default' : 'primary'}
        disabled={disabled}
        loading={suggest.isPending}
        onClick={run}
        data-testid="evidence-suggest"
        style={{ alignSelf: 'flex-start' }}
      >
        {t(again ? 'cases.evidence.suggestAgain' : 'cases.evidence.suggest')}
      </Button>
      <RequestError error={suggest.error} />
    </Flex>
  );
}
