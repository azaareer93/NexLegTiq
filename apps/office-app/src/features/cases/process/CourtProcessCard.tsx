import type { CourtProcess, FileProcessTracker, TrackedStep } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import {
  Bdi,
  ConfirmModal,
  EmptyState,
  ErrorState,
  isApiError,
  StatusTag,
  useApiErrorHandler,
  useFormat,
} from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import {
  Button,
  Card,
  DatePicker,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Skeleton,
  Steps,
  Typography,
} from 'antd';
import type { StepsProps } from 'antd';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useFileProcess, useFileProcessMutations } from './use-file-process';
import { useLocalName } from '../api/use-file-types';

type StepStatus = NonNullable<StepsProps['status']>;

/** A tracked step's look: done, current (overdue = error), or still to come (D-273). */
export function stepStatus(step: TrackedStep): StepStatus {
  if (step.completedOn) return 'finish';
  if (step.isCurrent) return step.isOverdue ? 'error' : 'process';
  return 'wait';
}

const notFuture = (day: Dayjs) => day.isAfter(dayjs(), 'day');
const isoDay = (day?: Dayjs | null) => (day ? day.format('YYYY-MM-DD') : undefined);

/** Pick one of the processes that fit the file and start it (today, or a past start date). */
function StartForm({
  fileId,
  suggestions,
  onDone,
}: {
  readonly fileId: string;
  readonly suggestions: readonly CourtProcess[];
  readonly onDone?: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const name = useLocalName();
  const { notify } = useApiErrorHandler();
  const { start } = useFileProcessMutations(fileId);
  const [processId, setProcessId] = useState<string>();
  const [startedOn, setStartedOn] = useState<Dayjs | null>(null);
  if (suggestions.length === 0) {
    return <EmptyState title={t('cases.process.noSuggestions')} />;
  }
  return (
    <Flex vertical gap={8}>
      <Select
        value={processId}
        onChange={setProcessId}
        placeholder={t('cases.process.choose')}
        aria-label={t('cases.process.choose')}
        options={suggestions.map((process) => ({
          value: process.id,
          label: `${isolate(name(process))} — ${t(`enums.courtType.${process.courtType}`)}`,
        }))}
        data-testid="process-choose"
      />
      <DatePicker
        value={startedOn}
        onChange={setStartedOn}
        format="DD/MM/YYYY"
        disabledDate={notFuture}
        placeholder={t('cases.process.startedOnToday')}
        aria-label={t('cases.process.startedOn')}
      />
      <Button
        type="primary"
        disabled={!processId}
        loading={start.isPending}
        onClick={() =>
          processId &&
          start.mutate(
            { processId, startedOn: isoDay(startedOn) },
            { onSuccess: () => onDone?.(), onError: notify },
          )
        }
        data-testid="process-start"
      >
        {t('cases.process.start')}
      </Button>
    </Flex>
  );
}

/** Complete the current step: today by default, or a past date, with an optional note. */
function CompleteModal({
  fileId,
  step,
  onClose,
}: {
  readonly fileId: string;
  readonly step: TrackedStep;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const name = useLocalName();
  const { notify } = useApiErrorHandler();
  const { complete } = useFileProcessMutations(fileId);
  const [form] = Form.useForm<{ completedOn?: Dayjs | null; note?: string }>();
  const submit = () => {
    const values = form.getFieldsValue();
    complete.mutate(
      {
        stepId: step.id,
        body: { completedOn: isoDay(values.completedOn), note: values.note?.trim() || undefined },
      },
      { onSuccess: onClose, onError: notify },
    );
  };
  return (
    <Modal
      open
      title={t('cases.process.completeTitle', { step: isolate(name(step)) })}
      okText={t('cases.process.complete')}
      cancelText={t('common.actions.cancel')}
      okButtonProps={{ 'data-testid': 'process-complete-confirm' }}
      confirmLoading={complete.isPending}
      onOk={submit}
      onCancel={onClose}
    >
      <Form form={form} layout="vertical">
        <Form.Item name="completedOn" label={t('cases.process.completedOn')}>
          <DatePicker
            format="DD/MM/YYYY"
            disabledDate={notFuture}
            placeholder={t('cases.process.today')}
            style={{ inlineSize: '100%' }}
          />
        </Form.Item>
        <Form.Item name="note" label={t('cases.process.note')}>
          <Input.TextArea rows={2} maxLength={1000} dir="auto" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function Tracker({
  fileId,
  tracker,
  canEdit,
}: {
  readonly fileId: string;
  readonly tracker: FileProcessTracker;
  readonly canEdit: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const format = useFormat();
  const name = useLocalName();
  const { notify } = useApiErrorHandler();
  const { undo } = useFileProcessMutations(fileId);
  const [completing, setCompleting] = useState<TrackedStep | null>(null);
  const [undoing, setUndoing] = useState<TrackedStep | null>(null);
  const done = tracker.steps.filter((step) => step.completedOn);
  const last = done.at(-1);
  const current = tracker.steps.find((step) => step.isCurrent);

  const dates = (step: TrackedStep) => {
    if (step.completedOn) {
      return t('cases.process.completedAt', { date: isolate(format.date(step.completedOn)) });
    }
    if (!step.expectedOn) return null;
    return (
      <Flex gap={4} wrap align="center">
        {t('cases.process.expectedAt', { date: isolate(format.date(step.expectedOn)) })}
        {step.isOverdue ? <StatusTag tone="error">{t('cases.process.overdue')}</StatusTag> : null}
      </Flex>
    );
  };

  return (
    <Flex vertical gap={12} data-testid="process-tracker">
      <Bdi>{name(tracker)}</Bdi>
      <Steps
        orientation="vertical"
        size="small"
        current={current ? tracker.steps.indexOf(current) : tracker.steps.length}
        items={tracker.steps.map((step) => ({
          title: <Bdi>{name(step)}</Bdi>,
          status: stepStatus(step),
          content: (
            <>
              {dates(step)}
              {step.description ? (
                <Typography.Paragraph
                  type="secondary"
                  dir="auto"
                  style={{ whiteSpace: 'pre-line', unicodeBidi: 'plaintext', marginBlock: 4 }}
                >
                  {step.description}
                </Typography.Paragraph>
              ) : null}
            </>
          ),
        }))}
      />
      {current === undefined ? (
        <StatusTag tone="success">{t('cases.process.finished')}</StatusTag>
      ) : null}
      {canEdit ? (
        <Flex gap={8} wrap>
          {current ? (
            <Button
              type="primary"
              onClick={() => setCompleting(current)}
              data-testid="process-complete"
            >
              {t('cases.process.complete')}
            </Button>
          ) : null}
          {last ? (
            <Button onClick={() => setUndoing(last)} data-testid="process-undo">
              {t('cases.process.undo')}
            </Button>
          ) : null}
        </Flex>
      ) : null}
      {completing ? (
        <CompleteModal fileId={fileId} step={completing} onClose={() => setCompleting(null)} />
      ) : null}
      <ConfirmModal
        open={undoing !== null}
        danger
        title={t('cases.process.undoTitle')}
        confirmText={t('cases.process.undo')}
        loading={undo.isPending}
        onConfirm={() =>
          undoing && undo.mutate(undoing.id, { onError: notify, onSettled: () => setUndoing(null) })
        }
        onCancel={() => setUndoing(null)}
      >
        {undoing ? t('cases.process.undoBody', { step: isolate(name(undoing)) }) : null}
      </ConfirmModal>
    </Flex>
  );
}

/**
 * The file's court process (Details tab, D-273): a step tracker with completion and expected dates, or the processes
 * that fit the file to start one. Changes follow editing the file.
 */
export function CourtProcessCard({
  fileId,
  canEdit,
}: {
  readonly fileId: string;
  readonly canEdit: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { referenceOf } = useApiErrorHandler();
  const query = useFileProcess(fileId);
  const [changing, setChanging] = useState(false);
  const data = query.data;
  const tracker = data?.tracker ?? null;
  // A process can be replaced only while no step is completed (else 422 BIZ-031).
  const replaceable = canEdit && tracker !== null && tracker.steps.every((s) => !s.completedOn);

  const body = () => {
    if (query.isError) {
      return (
        <ErrorState
          code={
            isApiError(query.error) && isErrorCode(query.error.code) ? query.error.code : undefined
          }
          requestId={referenceOf(query.error)}
          onRetry={() => void query.refetch()}
        />
      );
    }
    if (!data) return <Skeleton active title={false} paragraph={{ rows: 3 }} />;
    if (tracker && !changing) {
      return <Tracker fileId={fileId} tracker={tracker} canEdit={canEdit} />;
    }
    if (!canEdit) return <EmptyState title={t('cases.process.none')} />;
    return (
      <StartForm fileId={fileId} suggestions={data.suggestions} onDone={() => setChanging(false)} />
    );
  };

  return (
    <Card
      title={t('legal.courtProcess')}
      data-testid="case-card-process"
      extra={
        replaceable ? (
          <Button size="small" type="link" onClick={() => setChanging((value) => !value)}>
            {t(changing ? 'common.actions.cancel' : 'cases.process.change')}
          </Button>
        ) : null
      }
    >
      {body()}
    </Card>
  );
}
