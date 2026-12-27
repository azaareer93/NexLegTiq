import { TRANSCRIPTION_LANGUAGES } from '@nexlegtiq/shared-contracts';
import type { TranscriptionLanguage, VoiceNote } from '@nexlegtiq/shared-contracts';
import { isErrorCode } from '@nexlegtiq/shared-types';
import { useApiErrorHandler } from '@nexlegtiq/shared-ui';
import { isolate } from '@nexlegtiq/shared-utils';
import { Button, Flex, Select, Typography } from 'antd';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useVoiceNoteMutations } from './use-voice-notes';
import { VoiceNoteTaskSuggestions } from '../../ai/VoiceNoteTaskSuggestions';
import { VoiceNoteTranscriptText } from './VoiceNoteTranscriptText';

/** What the transcription is doing: running, or why it failed (the job's error code, in words). */
function TranscriptState({ note }: { readonly note: VoiceNote }) {
  const { t } = useTranslation();
  if (note.transcriptStatus === 'PENDING' && !note.canTranscribe) {
    return (
      <Typography.Text type="secondary" role="status">
        {t('cases.voiceNotes.transcribing')}
      </Typography.Text>
    );
  }
  if (note.transcriptStatus !== 'FAILED') return null;
  const code = note.transcriptErrorCode;
  return (
    <Typography.Text type="secondary">
      {t('cases.voiceNotes.transcriptFailed')}
      {code && isErrorCode(code) ? ` ${t(`errors.${code}`)}` : null}
    </Typography.Text>
  );
}

/** Ask for a transcript: the language, or let the provider tell Arabic from English. */
function TranscribeControls({
  fileId,
  note,
}: {
  readonly fileId: string;
  readonly note: VoiceNote;
}) {
  const { t } = useTranslation();
  const { notify } = useApiErrorHandler();
  const { transcribe } = useVoiceNoteMutations(fileId);
  const [language, setLanguage] = useState<TranscriptionLanguage>('AUTO');
  const labelId = useId();
  return (
    <Flex gap={8} wrap align="center">
      <span id={labelId} hidden>
        {t('cases.voiceNotes.transcribeLanguage')}
      </span>
      <Select
        size="small"
        value={language}
        onChange={setLanguage}
        aria-labelledby={labelId}
        style={{ minInlineSize: 140 }}
        options={TRANSCRIPTION_LANGUAGES.map((value) => ({
          value,
          label: t(`cases.voiceNotes.languages.${value}`),
        }))}
        data-testid={`voice-transcribe-language-${note.id}`}
      />
      <Button
        size="small"
        loading={transcribe.isPending}
        onClick={() => transcribe.mutate({ id: note.id, language }, { onError: notify })}
        aria-label={t('cases.voiceNotes.transcribeNamed', { name: isolate(note.filename) })}
        data-testid={`voice-transcribe-${note.id}`}
      >
        {t('cases.voiceNotes.transcribe')}
      </Button>
    </Flex>
  );
}

/**
 * A voice note's transcript (MVP-196, D-298) under its player: ask for one, see it run, then read it with the AI notice
 * and correct it (its author, OM or SL); then the tasks it suggests (MVP-197, D-299).
 */
export function VoiceNoteTranscript({
  fileId,
  note,
  canWrite,
}: {
  readonly fileId: string;
  readonly note: VoiceNote;
  readonly canWrite: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const done = note.transcriptStatus === 'DONE';
  return (
    <Flex vertical gap={8} data-testid={`voice-transcript-${note.id}`}>
      <TranscriptState note={note} />
      {canWrite && note.canTranscribe ? <TranscribeControls fileId={fileId} note={note} /> : null}
      {done ? (
        <div>
          <Button
            size="small"
            type="link"
            style={{ paddingInline: 0 }}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            data-testid={`voice-transcript-toggle-${note.id}`}
          >
            {t(open ? 'cases.voiceNotes.hideTranscript' : 'cases.voiceNotes.showTranscript')}
          </Button>
        </div>
      ) : null}
      {done && open ? (
        <VoiceNoteTranscriptText fileId={fileId} note={note} canWrite={canWrite} />
      ) : null}
      <VoiceNoteTaskSuggestions note={note} canWrite={canWrite} />
    </Flex>
  );
}
