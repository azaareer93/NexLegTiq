import { RobotOutlined } from '@ant-design/icons';
import type { Document } from '@nexlegtiq/shared-contracts';
import { AiDisclaimer, ApiErrorAlert, isApiError, LoadingSkeleton } from '@nexlegtiq/shared-ui';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Flex, Typography } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Results } from './ContractAnalysisResults';
import { QueryError } from './QueryError';
import {
  aiKeys,
  useAiJob,
  useContractAnalyses,
  useRequestContractAnalysis,
} from '../../../ai/use-ai';

const codeOf = (error: unknown): string | undefined => (isApiError(error) ? error.code : undefined);

/** The queued analysis: followed by `ai.job.*` events and, as the fallback, by polling. */
function PendingJob({
  jobId,
  documentId,
  onDone,
}: {
  readonly jobId: string;
  readonly documentId: string;
  readonly onDone: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data } = useAiJob(jobId);
  const status = data?.status;
  useEffect(() => {
    if (status !== 'SUCCEEDED') return;
    // The pending line goes only once the analysis is loaded.
    void queryClient.invalidateQueries({ queryKey: aiKeys.contract(documentId) }).then(onDone);
    void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
  }, [status, queryClient, onDone, documentId]);
  if (status === 'FAILED') {
    return (
      <Flex vertical gap={8} data-testid="contract-analysis-failed">
        <Alert type="error" showIcon title={t('documents.contractAnalysis.failed')} />
        <ApiErrorAlert error={{ code: data?.errorCode ?? 'SYS-001' }} />
        <Button onClick={onDone} style={{ alignSelf: 'flex-start' }}>
          {t('documents.contractAnalysis.dismiss')}
        </Button>
      </Flex>
    );
  }
  return (
    <span role="status" aria-busy data-testid="contract-analysis-pending">
      {t('documents.contractAnalysis.pending')}
    </span>
  );
}

/** Why the request was refused: the quota hint for AUTH-103 (D-144), else the localized error. */
function RequestError({ error }: { readonly error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  if (codeOf(error) === 'AUTH-103') {
    return (
      <Alert
        type="warning"
        showIcon
        title={t('aiSummary.quota.hint')}
        data-testid="contract-analysis-quota"
      />
    );
  }
  return <ApiErrorAlert error={error} />;
}

/** Asks for the analysis, or for a new one (`force`) when one is shown. */
function AnalyseButton({
  again,
  busy,
  onClick,
}: {
  readonly again: boolean;
  readonly busy: boolean;
  readonly onClick: (force: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      icon={<RobotOutlined />}
      type={again ? 'default' : 'primary'}
      loading={busy}
      onClick={() => onClick(again)}
      data-testid="contract-analyse"
      style={{ alignSelf: 'flex-start' }}
    >
      {t(again ? 'documents.contractAnalysis.analyseAgain' : 'documents.contractAnalysis.analyse')}
    </Button>
  );
}

/**
 * The Contract analysis tab of a document (MVP-182, D-282, D-285): asks for the analysis in the interface language,
 * follows its job, shows the score, clauses, missing clauses and recommendations, always with the AI disclaimer.
 */
export function ContractAnalysisPane({
  document,
}: {
  readonly document: Document;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const language = i18n.language.startsWith('ar') ? 'AR' : 'EN';
  const analyses = useContractAnalyses(document.id);
  const ask = useRequestContractAnalysis(document.id);
  const [jobId, setJobId] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const clearJob = useCallback(() => setJobId(null), []);
  const request = (force: boolean) =>
    ask.mutate(
      { language, force },
      {
        onSuccess: (answer) => {
          if ('jobId' in answer) setJobId(answer.jobId);
        },
        onError: (error) => {
          if (codeOf(error) === 'AI-005') setOff(true);
        },
      },
    );
  if (off || codeOf(analyses.error) === 'AI-005') {
    return (
      <Alert
        type="info"
        showIcon
        title={t('aiSummary.disabled')}
        data-testid="contract-analysis-disabled"
      />
    );
  }
  if (analyses.isError)
    return <QueryError error={analyses.error} onRetry={() => void analyses.refetch()} />;
  if (!analyses.data) return <LoadingSkeleton rows={6} />;
  const analysis = analyses.data.find((a) => a.language === language);
  let body: React.ReactNode;
  if (jobId) body = <PendingJob jobId={jobId} documentId={document.id} onDone={clearJob} />;
  else if (analysis) body = <Results analysis={analysis} documentName={document.name} />;
  else body = <Typography.Paragraph>{t('documents.contractAnalysis.intro')}</Typography.Paragraph>;
  return (
    <Flex vertical gap={12} data-testid="contract-analysis">
      {jobId ? null : (
        <AnalyseButton again={Boolean(analysis)} busy={ask.isPending} onClick={request} />
      )}
      <RequestError error={ask.error} />
      {body}
      <AiDisclaimer />
    </Flex>
  );
}
