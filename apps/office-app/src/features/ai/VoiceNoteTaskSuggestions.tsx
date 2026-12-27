import { RobotOutlined } from '@ant-design/icons';
import type { AiSummary, VoiceNote } from '@nexlegtiq/shared-contracts';
import { AiDisclaimer, ApiErrorAlert, useCan, useFormat } from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import { App, Button, Checkbox, DatePicker, Flex, Input, Select, Tag, Typography } from 'antd';
import type { Dayjs } from 'dayjs';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AiJobPending } from './AiJobPending';
import {
  useCreateTasksFromSummary,
  useRequestVoiceNoteSuggestions,
  useVoiceNoteSuggestions,
} from './use-ai';
import { matchAssignee, suggestedDue } from './voice-note-suggestions';
import { useAssignees } from '../tasks/api/use-assignees';

type Step = AiSummary['nextSteps'][number];
type Person = { readonly id: string; readonly fullName: string };

/** A suggestion as the user is shaping it; `assigneeId` undefined = the one the hint names (or the creator). */
interface Row {
  readonly picked: boolean;
  readonly title: string;
  readonly due: Dayjs | null;
  readonly assigneeId: string | null | undefined;
  readonly done: boolean;
}

const KEY = 'cases.voiceNotes.tasks';

/** What a picked row would create: the title as edited, its date (null = none) and the assignee, if any. */
function selection(row: Row, index: number, assigneeId: string | undefined) {
  return {
    index,
    title: row.title.trim(),
    dueDate: row.due ? row.due.format('YYYY-MM-DD') : null,
    ...(assigneeId ? { assigneeId } : {}),
  };
}

/** The editable fields of a picked suggestion: title, due date and, for `assign:task`, the assignee. */
function RowFields({
  index,
  row,
  people,
  assigneeId,
  onChange,
}: {
  readonly index: number;
  readonly row: Row;
  readonly people: readonly Person[] | null;
  readonly assigneeId: string | undefined;
  readonly onChange: (patch: Partial<Row>) => void;
}) {
  const { t } = useTranslation();
  return (
    <Flex gap={8} wrap style={{ paddingInlineStart: 24 }}>
      <Input
        size="small"
        value={row.title}
        maxLength={300}
        status={row.title.trim() ? undefined : 'error'}
        onChange={(event) => onChange({ title: event.target.value })}
        aria-label={t(`${KEY}.taskTitle`)}
        style={{ flex: '2 1 220px' }}
        data-testid={`voice-task-title-${index}`}
      />
      <DatePicker
        size="small"
        value={row.due}
        onChange={(due: Dayjs | null) => onChange({ due })}
        format="DD/MM/YYYY"
        placeholder={t(`${KEY}.dueDate`)}
        aria-label={t(`${KEY}.dueDate`)}
        data-testid={`voice-task-due-${index}`}
      />
      {people ? (
        <Select
          size="small"
          allowClear
          showSearch={{ optionFilterProp: 'label' }}
          value={assigneeId}
          onChange={(value?: string) => onChange({ assigneeId: value ?? null })}
          options={people.map((person) => ({ value: person.id, label: person.fullName }))}
          placeholder={t(`${KEY}.assignToMe`)}
          aria-label={t(`${KEY}.assignee`)}
          style={{ minInlineSize: 180 }}
          data-testid={`voice-task-assignee-${index}`}
        />
      ) : null}
    </Flex>
  );
}

/** What the note said about a suggestion that is not picked: its deadline and who it named. */
function SaidLine({ due, hint }: { readonly due: Dayjs | null; readonly hint: string | null }) {
  const { t } = useTranslation();
  const format = useFormat();
  if (!due && !hint) return null;
  return (
    <Typography.Text type="secondary" style={{ paddingInlineStart: 24 }}>
      {due ? format.date(due.format('YYYY-MM-DD')) : null}
      {due && hint ? ' · ' : null}
      {hint ? t(`${KEY}.mentioned`, { name: isolate(hint) }) : null}
    </Typography.Text>
  );
}

/** One suggestion: a checkbox with what the note said (deadline, who it named); its fields once picked. */
function SuggestionRow({
  index,
  step,
  row,
  people,
  assigneeId,
  disabled,
  onChange,
}: {
  readonly index: number;
  readonly step: Step;
  readonly row: Row;
  readonly people: readonly Person[] | null;
  readonly assigneeId: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (patch: Partial<Row>) => void;
}) {
  const { t } = useTranslation();
  return (
    <Flex vertical gap={4} data-testid={`voice-task-${index}`}>
      <Flex gap={8} wrap align="center">
        <Checkbox
          checked={row.picked}
          disabled={disabled || row.done}
          onChange={(event) => onChange({ picked: event.target.checked })}
          data-testid={`voice-task-pick-${index}`}
        >
          <span dir="auto">{step.action}</span>
        </Checkbox>
        {row.done ? <Tag>{t(`${KEY}.created`)}</Tag> : null}
      </Flex>
      {row.picked ? null : <SaidLine due={row.due} hint={step.assigneeHint} />}
      {row.picked && !row.done ? (
        <RowFields
          index={index}
          row={row}
          people={people}
          assigneeId={assigneeId}
          onChange={onChange}
        />
      ) : null}
    </Flex>
  );
}

/**
 * The suggestions of one voice note as a checklist (D-299): the user picks, retitles, dates and assigns; only the
 * picked ones become tasks, and only on the click (CLAUDE.md #8). The hint preselects a colleague the note named.
 */
function SuggestionList({
  note,
  summary,
}: {
  readonly note: VoiceNote;
  readonly summary: AiSummary;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const mayCreate = useCan('create:task');
  const canAssign = useCan('assign:task');
  const assignees = useAssignees(canAssign);
  const create = useCreateTasksFromSummary();
  const [rows, setRows] = useState<Row[]>(() =>
    summary.nextSteps.map((step) => ({
      picked: false,
      title: step.action,
      due: suggestedDue(note.createdAt, step.dueInDays),
      assigneeId: undefined,
      done: false,
    })),
  );
  const assigneeOf = (row: Row, step: Step): string | undefined =>
    row.assigneeId === undefined
      ? matchAssignee(step.assigneeHint, assignees)
      : (row.assigneeId ?? undefined);
  const update = (index: number, patch: Partial<Row>) =>
    setRows((all) => all.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const picked = rows.flatMap((row, index) => (row.picked && !row.done ? [index] : []));
  const untitled = picked.some((index) => !rows[index]?.title.trim());
  const submit = async () => {
    const selected = picked.map((index) => {
      const row = rows[index] as Row;
      const step = summary.nextSteps[index] as Step;
      return selection(row, index, canAssign ? assigneeOf(row, step) : undefined);
    });
    await create.mutateAsync({ id: summary.id, body: { selected } });
    void message.success(t(`${KEY}.createdCount`, { count: selected.length }));
    setRows((all) =>
      all.map((row, i) => (picked.includes(i) ? { ...row, picked: false, done: true } : row)),
    );
  };
  return (
    <Flex vertical gap={8} data-testid={`voice-tasks-${note.id}`}>
      <Typography.Text strong>{t(`${KEY}.title`)}</Typography.Text>
      <Typography.Paragraph dir="auto" style={{ marginBlockEnd: 0 }}>
        {summary.summary}
      </Typography.Paragraph>
      {summary.nextSteps.length === 0 ? (
        <Typography.Text type="secondary">{t(`${KEY}.none`)}</Typography.Text>
      ) : (
        <>
          <Typography.Text type="secondary">{t(`${KEY}.intro`)}</Typography.Text>
          {summary.nextSteps.map((step, index) => {
            const row = rows[index] as Row;
            return (
              <SuggestionRow
                key={index}
                index={index}
                step={step}
                row={row}
                people={canAssign ? assignees : null}
                assigneeId={assigneeOf(row, step)}
                disabled={!mayCreate}
                onChange={(patch) => update(index, patch)}
              />
            );
          })}
        </>
      )}
      {untitled ? (
        <Typography.Text type="danger" role="alert">
          {t(`${KEY}.titleRequired`)}
        </Typography.Text>
      ) : null}
      {mayCreate && summary.nextSteps.length ? (
        <Button
          type="primary"
          size="small"
          disabled={picked.length === 0 || untitled}
          loading={create.isPending}
          onClick={() => void submit().catch(() => undefined)}
          data-testid={`voice-tasks-create-${note.id}`}
          style={{ alignSelf: 'flex-start' }}
        >
          {t(`${KEY}.create`)}
        </Button>
      ) : null}
      {create.isError ? <ApiErrorAlert error={create.error} /> : null}
      <AiDisclaimer />
    </Flex>
  );
}

/** Ask for suggestions, follow the job, then show them; in the interface language. */
function SuggestionsCard({ note }: { readonly note: VoiceNote }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language.startsWith('ar') ? 'AR' : 'EN';
  const suggestions = useVoiceNoteSuggestions(note.id);
  const ask = useRequestVoiceNoteSuggestions(note.id);
  const [jobId, setJobId] = useState<string | null>(null);
  const clearJob = useCallback(() => setJobId(null), []);
  const summary = suggestions.data?.find((s) => s.language === language) ?? null;
  if (summary) return <SuggestionList key={summary.id} note={note} summary={summary} />;
  if (jobId) {
    return (
      <AiJobPending
        jobId={jobId}
        onDone={clearJob}
        label={t(`${KEY}.pending`)}
        testId={`voice-tasks-${note.id}`}
      />
    );
  }
  const request = async () => {
    const answer = await ask.mutateAsync(language);
    if ('jobId' in answer) setJobId(answer.jobId);
  };
  return (
    <Flex vertical gap={8}>
      <div>
        <Button
          size="small"
          icon={<RobotOutlined aria-hidden />}
          loading={ask.isPending}
          onClick={() => void request().catch(() => undefined)}
          aria-label={t(`${KEY}.suggestNamed`, { name: isolate(note.filename) })}
          data-testid={`voice-suggest-${note.id}`}
        >
          {t(`${KEY}.suggest`)}
        </Button>
      </div>
      {ask.isError ? <ApiErrorAlert error={ask.error} /> : null}
    </Flex>
  );
}

/**
 * Tasks suggested from a voice note's transcript (MVP-197, D-299), under its transcript: for `use:ai` holders who may
 * write on the file, once the transcript is done; never for a confidential note (it is never sent to a provider).
 */
export function VoiceNoteTaskSuggestions({
  note,
  canWrite,
}: {
  readonly note: VoiceNote;
  readonly canWrite: boolean;
}): React.JSX.Element | null {
  const mayUseAi = useCan('use:ai');
  if (!mayUseAi || !canWrite || note.isConfidential || note.transcriptStatus !== 'DONE') {
    return null;
  }
  return <SuggestionsCard note={note} />;
}
