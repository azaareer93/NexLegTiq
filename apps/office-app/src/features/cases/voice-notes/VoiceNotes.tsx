import { LockOutlined } from '@ant-design/icons';
import type { VoiceNote } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import type { VoiceNoteStatus } from '@nexlegtiq/shared-types';
import {
  Bdi,
  ConfirmModal,
  EmptyState,
  ErrorState,
  isApiError,
  LoadingSkeleton,
  Ltr,
  StatusTag,
  useApiErrorHandler,
  useFormat,
} from '@nexlegtiq/shared-ui';
import type { StatusTone } from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import { Button, Card, Flex, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { clock } from './audio-file';
import { useVoiceNoteMutations, useVoiceNotes } from './use-voice-notes';
import { VoiceNoteComposer } from './VoiceNoteComposer';
import { VoiceNotePlayer } from './VoiceNotePlayer';
import { VoiceNoteTranscript } from './VoiceNoteTranscript';
import { useSize } from '../documents/DocumentsTable';

/** READY needs no tag: it has a play button. */
const TONES: Readonly<Partial<Record<VoiceNoteStatus, StatusTone>>> = {
  SCANNING: 'info',
  QUARANTINED: 'error',
  FAILED: 'warning',
};

function VoiceNoteCard({
  fileId,
  note,
  canWrite,
}: {
  readonly fileId: string;
  readonly note: VoiceNote;
  readonly canWrite: boolean;
}) {
  const { t } = useTranslation();
  const format = useFormat();
  const size = useSize();
  const { notify } = useApiErrorHandler();
  const { retry, remove } = useVoiceNoteMutations(fileId);
  const [deleting, setDeleting] = useState(false);
  const tone = TONES[note.status];
  return (
    <Card size="small" data-testid={`voice-${note.id}`}>
      <Flex vertical gap={8}>
        <Flex gap={8} wrap align="center">
          <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
            <Bdi>{note.filename}</Bdi>
          </Typography.Text>
          {note.isConfidential ? (
            <Tag icon={<LockOutlined aria-hidden />}>{t('cases.notes.confidential')}</Tag>
          ) : null}
          {tone ? (
            <StatusTag tone={tone}>{t(`enums.voiceNoteStatus.${note.status}`)}</StatusTag>
          ) : null}
        </Flex>
        <Flex gap={8} wrap component="span">
          <Typography.Text type="secondary">
            {t('cases.notes.by', { name: isolate(note.author.fullName) })} ·{' '}
            {format.relative(note.createdAt)}
          </Typography.Text>
          {note.durationSeconds ? (
            <Typography.Text type="secondary">
              <Ltr>{clock(note.durationSeconds, (digit) => format.number(digit))}</Ltr>
            </Typography.Text>
          ) : null}
          <Typography.Text type="secondary">{size(note.sizeBytes)}</Typography.Text>
        </Flex>
        {note.status === 'READY' ? (
          <>
            <VoiceNotePlayer
              fileId={fileId}
              note={note}
              label={t('cases.voiceNotes.of', {
                name: isolate(note.author.fullName),
                date: isolate(format.dateTime(note.createdAt)),
              })}
            />
            <VoiceNoteTranscript fileId={fileId} note={note} canWrite={canWrite} />
          </>
        ) : null}
        {note.status === 'QUARANTINED' || note.status === 'FAILED' ? (
          <Typography.Text type="secondary">
            {t(`cases.voiceNotes.explain.${note.status}`)}
          </Typography.Text>
        ) : null}
        {canWrite ? (
          <Flex gap={8} wrap>
            {note.canRetry ? (
              <Button
                size="small"
                loading={retry.isPending}
                onClick={() => retry.mutate(note.id, { onError: notify })}
                aria-label={t('cases.voiceNotes.retryNamed', { name: isolate(note.filename) })}
                data-testid={`voice-retry-${note.id}`}
              >
                {t('cases.voiceNotes.retry')}
              </Button>
            ) : null}
            {note.canDelete ? (
              <Button
                size="small"
                danger
                onClick={() => setDeleting(true)}
                aria-label={t('cases.voiceNotes.deleteNamed', { name: isolate(note.filename) })}
                data-testid={`voice-delete-${note.id}`}
              >
                {t('common.actions.delete')}
              </Button>
            ) : null}
          </Flex>
        ) : null}
      </Flex>
      <ConfirmModal
        open={deleting}
        danger
        title={t('cases.voiceNotes.deleteTitle')}
        confirmText={t('common.actions.delete')}
        loading={remove.isPending}
        onConfirm={() =>
          remove.mutate(note.id, { onSettled: () => setDeleting(false), onError: notify })
        }
        onCancel={() => setDeleting(false)}
      >
        {t('cases.voiceNotes.deleteBody')}
      </ConfirmModal>
    </Card>
  );
}

/** The voice notes of a file (MVP-195, D-291), in its Notes tab: record or upload, then play once scanned. */
export function VoiceNotes({
  fileId,
  canWrite,
  canConfidential,
}: {
  readonly fileId: string;
  /** May edit the file, and it is not archived. */
  readonly canWrite: boolean;
  /** Who may make confidential notes (D-154). */
  readonly canConfidential: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { referenceOf } = useApiErrorHandler();
  const notes = useVoiceNotes(fileId);
  const list = () => {
    if (notes.data) {
      return notes.data.length === 0 ? (
        <EmptyState title={t('cases.voiceNotes.empty')} />
      ) : (
        notes.data.map((note) => (
          <VoiceNoteCard key={note.id} fileId={fileId} note={note} canWrite={canWrite} />
        ))
      );
    }
    if (!notes.isError) return <LoadingSkeleton rows={3} />;
    const { error } = notes;
    return (
      <ErrorState
        code={isApiError(error) && isErrorCode(error.code) ? error.code : undefined}
        requestId={referenceOf(error)}
        onRetry={() => void notes.refetch()}
      />
    );
  };
  return (
    <Flex component="section" vertical gap={16} data-testid="voice-notes">
      <Typography.Title level={2} style={{ fontSize: 16, marginBlock: 0 }}>
        {t('cases.voiceNotes.title')}
      </Typography.Title>
      {/* Outside the list's states: a failed refresh must not take a recording with it. */}
      {canWrite ? <VoiceNoteComposer fileId={fileId} canConfidential={canConfidential} /> : null}
      {list()}
    </Flex>
  );
}
