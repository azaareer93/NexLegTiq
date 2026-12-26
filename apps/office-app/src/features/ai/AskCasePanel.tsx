import { AskCaseQuestionSchema } from '@nexlegtiq/shared-contracts';
import type { CaseAnswer, CaseAnswerCitation } from '@nexlegtiq/shared-contracts';
import {
  AiDisclaimer,
  ApiErrorAlert,
  Bdi,
  isApiError,
  LoadingSkeleton,
  useApiErrorHandler,
} from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, Flex, Form, Input, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { aiKeys, useAiJob, useAskCase, useCaseAnswer } from './use-ai';
import { zodRule } from '../auth/forms';
import { DocumentPreviewDrawer } from '../cases/documents/preview/DocumentPreviewDrawer';

interface Asked {
  readonly jobId: string;
  readonly question: string;
}
type OnOpen = (citation: CaseAnswerCitation) => void;

const PLAIN = { whiteSpace: 'pre-wrap', unicodeBidi: 'plaintext', textAlign: 'start' } as const;

/** The answer with its `[n]` markers as buttons, each isolated so it keeps its place in either direction. */
function AnswerText({ answer, citations, onOpen }: CaseAnswer & { readonly onOpen: OnOpen }) {
  const { t } = useTranslation();
  return (
    <Typography.Paragraph style={{ ...PLAIN, marginBlockEnd: 0 }} data-testid="ask-answer-text">
      {/* Split with one capturing group: the markers are the odd parts. */}
      {(answer ?? '').split(/\[(\d+)\]/).map((part, index) => {
        const citation =
          index % 2 === 1 ? citations.find((c) => String(c.number) === part) : undefined;
        if (!citation) return part;
        return (
          <Bdi key={index}>
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 2, blockSize: 'auto' }}
              onClick={() => onOpen(citation)}
              aria-label={t('aiSummary.ask.openSource', {
                number: citation.number,
                name: isolate(citation.document.name),
              })}
              data-testid={`ask-marker-${citation.number}`}
            >
              {`[${citation.number}]`}
            </Button>
          </Bdi>
        );
      })}
    </Typography.Paragraph>
  );
}

function Answer({ answer, onOpen }: { readonly answer: CaseAnswer; readonly onOpen: OnOpen }) {
  const { t } = useTranslation();
  return (
    <Flex vertical gap={12} data-testid="ask-answer">
      <AiDisclaimer />
      {answer.status === 'NOT_FOUND' ? (
        <Alert
          type="info"
          showIcon
          title={t('aiSummary.ask.notFound')}
          description={t('aiSummary.ask.notFoundHint')}
          data-testid="ask-not-found"
        />
      ) : null}
      {answer.status === 'PARTIALLY_VERIFIED' ? (
        <Alert
          type="warning"
          showIcon
          title={t('aiSummary.ask.partial')}
          description={t('aiSummary.ask.partialHint')}
          data-testid="ask-partial"
        />
      ) : null}
      {answer.answer ? <AnswerText {...answer} onOpen={onOpen} /> : null}
      {answer.citations.length > 0 ? (
        <section aria-label={t('aiSummary.ask.sources')}>
          <Typography.Text strong>{t('aiSummary.ask.sources')}</Typography.Text>
          <ol style={{ paddingInlineStart: 24, marginBlock: 8 }}>
            {answer.citations.map((citation) => (
              <li key={citation.number} data-testid={`ask-source-${citation.number}`}>
                <Button
                  type="link"
                  size="small"
                  style={{ paddingInline: 0, blockSize: 'auto', whiteSpace: 'normal' }}
                  onClick={() => onOpen(citation)}
                >
                  <Bdi>{citation.document.name}</Bdi>
                </Button>{' '}
                <Tag>
                  {t('aiSummary.ask.place', {
                    version: citation.document.versionNumber,
                    passage: citation.chunkIndex + 1,
                  })}
                </Tag>
                <blockquote style={{ ...PLAIN, marginBlock: 4, marginInline: 0 }}>
                  {citation.quote}
                </blockquote>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <Typography.Text type="secondary">
        {t('aiSummary.model', { model: isolate(answer.model) })}
      </Typography.Text>
    </Flex>
  );
}

/** One question of the session: its job is followed by `ai.job.*` events and polling, then the answer is read. */
function Question({
  fileId,
  asked: { jobId, question },
  onOpen,
}: {
  readonly fileId: string;
  readonly asked: Asked;
  readonly onOpen: OnOpen;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: job } = useAiJob(jobId);
  const succeeded = job?.status === 'SUCCEEDED';
  const answer = useCaseAnswer(fileId, jobId, succeeded);
  useEffect(() => {
    if (succeeded) void queryClient.invalidateQueries({ queryKey: aiKeys.usage });
  }, [succeeded, queryClient]);
  const body = () => {
    if (job?.status === 'FAILED') {
      return (
        <Flex vertical gap={8} data-testid="ask-failed">
          <Alert type="error" showIcon title={t('aiSummary.ask.failed')} />
          <ApiErrorAlert error={{ code: job.errorCode ?? 'SYS-001' }} />
        </Flex>
      );
    }
    if (answer.error) return <ApiErrorAlert error={answer.error} />;
    if (answer.data) return <Answer answer={answer.data} onOpen={onOpen} />;
    return (
      <div aria-busy data-testid="ask-pending">
        <span role="status">{t('aiSummary.ask.pending')}</span>
        <LoadingSkeleton rows={2} />
      </div>
    );
  };
  return (
    <Card size="small" type="inner" data-testid={`ask-question-${jobId}`}>
      <Flex vertical gap={12}>
        <Typography.Text strong style={PLAIN}>
          {question}
        </Typography.Text>
        {body()}
      </Flex>
    </Card>
  );
}

/**
 * "Ask about this file" (D-290): each question is answered on its own from the documents the user may see. The list lives
 * as long as the page does. A source opens its document's text at the quoted passage.
 */
export function AskCasePanel({
  fileId,
  onAiOff,
}: {
  readonly fileId: string;
  readonly onAiOff: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const { translateKey } = useApiErrorHandler();
  const ask = useAskCase(fileId);
  const [form] = Form.useForm<{ question: string }>();
  const [asked, setAsked] = useState<readonly Asked[]>([]);
  const [open, setOpen] = useState<CaseAnswerCitation | null>(null);

  const submit = (values: { question: string }) => {
    const question = values.question.trim();
    ask.mutate(
      { question, language: i18n.language.startsWith('ar') ? 'AR' : 'EN' },
      {
        onSuccess: ({ jobId }) => {
          // The same question asked twice while it runs is one job (D-148).
          setAsked((all) =>
            all.some((a) => a.jobId === jobId) ? all : [{ jobId, question }, ...all],
          );
          form.resetFields();
        },
        onError: (error) => {
          if (isApiError(error) && error.code === 'AI-005') onAiOff();
        },
      },
    );
  };

  return (
    <Card size="small" title={t('aiSummary.ask.title')} data-testid="ask-case">
      <Flex vertical gap={12}>
        <Form form={form} layout="vertical" onFinish={submit}>
          <Form.Item
            name="question"
            label={t('aiSummary.ask.question')}
            extra={t('aiSummary.ask.hint')}
            rules={zodRule(AskCaseQuestionSchema.shape.question, translateKey)}
          >
            <Input.TextArea
              rows={2}
              dir="auto"
              maxLength={1000}
              showCount
              data-testid="ask-question"
            />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={ask.isPending} data-testid="ask-submit">
            {t('aiSummary.ask.submit')}
          </Button>
        </Form>
        {isApiError(ask.error) && ask.error.code === 'AUTH-103' ? (
          <Alert
            type="warning"
            showIcon
            title={t('aiSummary.quota.hint')}
            data-testid="ask-quota"
          />
        ) : (
          <ApiErrorAlert error={ask.error} />
        )}
        {asked.map((entry) => (
          <Question key={entry.jobId} fileId={fileId} asked={entry} onOpen={setOpen} />
        ))}
      </Flex>
      {open ? (
        <DocumentPreviewDrawer
          fileId={fileId}
          documentId={open.document.id}
          canUpload={false}
          passage={{
            versionNumber: open.document.versionNumber,
            start: open.start,
            end: open.end,
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </Card>
  );
}
