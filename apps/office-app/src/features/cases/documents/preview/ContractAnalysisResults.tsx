import type { ContractAnalysis } from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, useCan, useFormat } from '@nexlegtiq/shared-ui';
import {
  App,
  Button,
  Checkbox,
  Flex,
  List,
  Popconfirm,
  Progress,
  Tag,
  Typography,
  theme,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCreateTasksFromRecommendations } from '../../../ai/use-ai';

const RISK_TAG = { LOW: 'success', MEDIUM: 'warning', HIGH: 'error' } as const;
const RISK_TOKEN = { LOW: 'colorSuccess', MEDIUM: 'colorWarning', HIGH: 'colorError' } as const;
const TITLE_MAX = 300;

/** Control characters and bidi overrides/isolates, which task fields refuse (D-054): model text may carry them. */
const UNSAFE = /[\p{Cc}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

/** A recommendation as a task title: one line, without characters the API refuses, within the title limit. */
export const taskTitle = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').replace(UNSAFE, '').trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
};

/** Picked recommendations become tasks on the file only after the user confirms (CLAUDE.md #8, D-285). */
function Recommendations({
  analysis,
  documentName,
}: {
  readonly analysis: ContractAnalysis;
  readonly documentName: string;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const format = useFormat();
  const mayCreate = useCan('create:task');
  const create = useCreateTasksFromRecommendations();
  const [picked, setPicked] = useState<number[]>([]);
  const [done, setDone] = useState<number[]>([]);
  const submit = () => {
    const order = [...picked].sort((a, b) => a - b);
    const description = t('documents.contractAnalysis.taskDescription', {
      name: documentName,
    });
    create.mutate(
      {
        bodies: order.map((index) => ({
          title: taskTitle(analysis.recommendations[index] ?? ''),
          description,
          fileId: analysis.fileId,
          priority: 'MEDIUM',
        })),
        onCreated: (at) => {
          const index = order[at] as number;
          setDone((d) => [...d, index]);
          setPicked((p) => p.filter((i) => i !== index));
        },
      },
      {
        onSuccess: () =>
          void message.success(
            t('documents.contractAnalysis.tasksCreated', { number: format.number(order.length) }),
          ),
      },
    );
  };
  if (analysis.recommendations.length === 0) {
    return (
      <Typography.Text type="secondary">
        {t('documents.contractAnalysis.noRecommendations')}
      </Typography.Text>
    );
  }
  return (
    <Flex vertical gap={8}>
      <Checkbox.Group
        value={picked}
        onChange={(values) => setPicked(values as number[])}
        disabled={!mayCreate || create.isPending}
        style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
      >
        {analysis.recommendations.map((text, index) => (
          <Checkbox
            key={index}
            value={index}
            disabled={done.includes(index)}
            data-testid={`contract-recommendation-${index}`}
          >
            <span dir="auto">{text}</span>
            {done.includes(index) ? (
              <Tag style={{ marginInlineStart: 8 }}>{t('documents.contractAnalysis.created')}</Tag>
            ) : null}
          </Checkbox>
        ))}
      </Checkbox.Group>
      {mayCreate ? (
        <Popconfirm
          title={t('documents.contractAnalysis.confirmTitle', {
            number: format.number(picked.length),
          })}
          okText={t('documents.contractAnalysis.confirmOk')}
          cancelText={t('documents.contractAnalysis.cancel')}
          onConfirm={submit}
          disabled={picked.length === 0}
        >
          <Button
            type="primary"
            disabled={picked.length === 0}
            loading={create.isPending}
            data-testid="contract-create-tasks"
            style={{ alignSelf: 'flex-start' }}
          >
            {t('documents.contractAnalysis.createTasks')}
          </Button>
        </Popconfirm>
      ) : null}
      {create.isError ? <ApiErrorAlert error={create.error} /> : null}
    </Flex>
  );
}

/** A contract analysis (D-282): score gauge, risky clauses with their quotes, missing clauses and recommendations. */
export function Results({
  analysis,
  documentName,
}: {
  readonly analysis: ContractAnalysis;
  readonly documentName: string;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const { token } = theme.useToken();
  const level = t(`enums.aiRiskLevel.${analysis.riskLevel}`);
  return (
    <Flex vertical gap={16} data-testid="contract-analysis-result">
      <Flex gap={16} align="center" wrap>
        <Progress
          type="dashboard"
          percent={analysis.riskScore}
          strokeColor={token[RISK_TOKEN[analysis.riskLevel]]}
          format={() => format.number(analysis.riskScore)}
          aria-label={t('documents.contractAnalysis.scoreLabel', {
            score: format.number(analysis.riskScore),
          })}
          data-testid="contract-risk-score"
        />
        <Flex vertical gap={4}>
          <span>
            {t('documents.contractAnalysis.score')}{' '}
            <Tag color={RISK_TAG[analysis.riskLevel]} data-testid="contract-risk-level">
              {level}
            </Tag>
          </span>
          <Typography.Text type="secondary">
            {t('documents.contractAnalysis.jurisdiction', {
              jurisdiction: t(`enums.jurisdiction.${analysis.jurisdiction}`),
            })}
          </Typography.Text>
        </Flex>
      </Flex>
      <List
        size="small"
        header={<Typography.Text strong>{t('documents.contractAnalysis.clauses')}</Typography.Text>}
        locale={{ emptyText: t('documents.contractAnalysis.noClauses') }}
        dataSource={analysis.clauses}
        renderItem={(clause) => (
          <List.Item>
            <Flex vertical gap={4} style={{ inlineSize: '100%' }}>
              <span>
                <Typography.Text strong dir="auto">
                  {clause.title}
                </Typography.Text>{' '}
                <Tag color={RISK_TAG[clause.risk]}>{t(`enums.aiRiskLevel.${clause.risk}`)}</Tag>
              </span>
              <blockquote
                dir="auto"
                style={{
                  margin: 0,
                  paddingInlineStart: 12,
                  borderInlineStart: `3px solid ${token.colorBorder}`,
                  unicodeBidi: 'plaintext',
                  textAlign: 'start',
                }}
              >
                {clause.excerpt}
              </blockquote>
              <Typography.Text type="secondary" dir="auto">
                {clause.explanation}
              </Typography.Text>
            </Flex>
          </List.Item>
        )}
      />
      {analysis.droppedClauses > 0 ? (
        <Typography.Text type="secondary" data-testid="contract-dropped">
          {t('documents.contractAnalysis.dropped', {
            number: format.number(analysis.droppedClauses),
          })}
        </Typography.Text>
      ) : null}
      <List
        size="small"
        header={<Typography.Text strong>{t('documents.contractAnalysis.missing')}</Typography.Text>}
        locale={{ emptyText: t('documents.contractAnalysis.noMissing') }}
        dataSource={analysis.missingClauses}
        renderItem={(item) => <List.Item dir="auto">{item}</List.Item>}
      />
      <Typography.Text strong>{t('documents.contractAnalysis.recommendations')}</Typography.Text>
      <Recommendations key={analysis.id} analysis={analysis} documentName={documentName} />
    </Flex>
  );
}
