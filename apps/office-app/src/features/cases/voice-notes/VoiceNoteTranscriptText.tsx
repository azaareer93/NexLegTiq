import { MAX_TRANSCRIPT_CHARS } from '@nexlegtiq/shared-contracts';
import type { VoiceNote, VoiceNoteTranscript } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import {
  AiDisclaimer,
  ErrorState,
  isApiError,
  LoadingSkeleton,
  useApiErrorHandler,
  useFormat,
} from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import { App, Button, Flex, Input, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useVoiceNoteMutations, useVoiceNoteTranscript } from './use-voice-notes';

interface Props {
  readonly fileId: string;
  readonly note: VoiceNote;
  readonly canWrite: boolean;
}

/** The text as written, or a note that nothing was heard; right to left when it is Arabic. */
function Text({ id, text }: { readonly id: string; readonly text: string | null }) {
  const { t } = useTranslation();
  return (
    <Typography.Paragraph
      dir="auto"
      style={{ whiteSpace: 'pre-wrap', unicodeBidi: 'plaintext', marginBlock: 0 }}
      data-testid={`voice-transcript-text-${id}`}
    >
      {text || t('cases.voiceNotes.transcriptEmpty')}
    </Typography.Paragraph>
  );
}

/** Who corrected it and when, once someone did. */
function Edited({ transcript }: { readonly transcript: VoiceNoteTranscript }) {
  const { t } = useTranslation();
  const format = useFormat();
  const { editedBy, editedAt } = transcript;
  if (!editedBy || !editedAt) return null;
  return (
    <Typography.Text type="secondary">
      {t('cases.voiceNotes.transcriptEdited', {
        name: isolate(editedBy.fullName),
        date: isolate(format.dateTime(editedAt)),
      })}
    </Typography.Text>
  );
}

/** The transcript with the AI notice; its author, OM or SL may correct it (D-298). */
function Transcript({
  fileId,
  note,
  canWrite,
  transcript,
}: Props & { readonly transcript: VoiceNoteTranscript }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { notify } = useApiErrorHandler();
  const { saveTranscript } = useVoiceNoteMutations(fileId);
  const [draft, setDraft] = useState<string | null>(null);
  const save = (text: string) =>
    saveTranscript.mutate(
      { id: note.id, text },
      {
        onSuccess: () => {
          setDraft(null);
          void message.success(t('cases.voiceNotes.transcriptSaved'));
        },
        onError: notify,
      },
    );
  const editing = draft !== null;
  return (
    <Flex
      vertical
      gap={8}
      component="section"
      aria-label={t('cases.voiceNotes.transcriptOf', { name: isolate(note.filename) })}
    >
      <AiDisclaimer />
      <Typography.Text type="secondary">{t('cases.voiceNotes.transcriptHint')}</Typography.Text>
      {editing ? (
        <Input.TextArea
          dir="auto"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          autoSize={{ minRows: 3, maxRows: 16 }}
          maxLength={MAX_TRANSCRIPT_CHARS}
          aria-label={t('cases.voiceNotes.editTranscript')}
          data-testid={`voice-transcript-input-${note.id}`}
        />
      ) : (
        <Text id={note.id} text={transcript.text} />
      )}
      <Edited transcript={transcript} />
      {canWrite && transcript.canEdit && !editing ? (
        <div>
          <Button
            size="small"
            onClick={() => setDraft(transcript.text ?? '')}
            data-testid={`voice-transcript-edit-${note.id}`}
          >
            {t('cases.voiceNotes.editTranscript')}
          </Button>
        </div>
      ) : null}
      {editing ? (
        <Flex gap={8} wrap>
          <Button
            size="small"
            type="primary"
            loading={saveTranscript.isPending}
            onClick={() => save(draft)}
            data-testid={`voice-transcript-save-${note.id}`}
          >
            {t('common.actions.save')}
          </Button>
          <Button size="small" onClick={() => setDraft(null)}>
            {t('common.actions.cancel')}
          </Button>
        </Flex>
      ) : null}
    </Flex>
  );
}

/** Reads the transcript when it is opened. */
export function VoiceNoteTranscriptText(props: Props): React.JSX.Element {
  const { referenceOf } = useApiErrorHandler();
  const transcript = useVoiceNoteTranscript(props.fileId, props.note.id, true);
  if (transcript.data) return <Transcript {...props} transcript={transcript.data} />;
  if (!transcript.isError) return <LoadingSkeleton rows={2} />;
  const { error } = transcript;
  return (
    <ErrorState
      code={isApiError(error) && isErrorCode(error.code) ? error.code : undefined}
      requestId={referenceOf(error)}
      onRetry={() => void transcript.refetch()}
    />
  );
}
