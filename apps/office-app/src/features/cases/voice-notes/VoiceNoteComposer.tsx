import { AudioOutlined, UploadOutlined } from '@ant-design/icons';
import { MAX_RECORDING_SECONDS, MAX_UPLOAD_BYTES } from '@nexlegtiq/shared-contracts';
import { ApiErrorAlert, Bdi, ConfirmModal, Ltr, useFormat } from '@nexlegtiq/shared-ui';
import { Alert, App, Button, Card, Checkbox, Flex, Progress, Typography, Upload } from 'antd';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';

import { ACCEPT_AUDIO, audioProblem, clock, wholeSeconds } from './audio-file';
import type { AudioProblem } from './audio-file';
import { useRecorder } from './use-recorder';
import { useVoiceNoteMutations } from './use-voice-notes';

const SR_ONLY: React.CSSProperties = {
  position: 'absolute',
  inlineSize: 1,
  blockSize: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
};
const MAX_MB = MAX_UPLOAD_BYTES / (1024 * 1024);

interface Draft {
  readonly file: Blob;
  readonly filename: string;
  readonly seconds: number | null;
  /** An object URL of the audio, for listening before it is saved. */
  readonly url: string;
}

/** Leaving the file (in the app or the browser) asks first while there is audio that exists nowhere else. */
function useUnsavedGuard(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsaved]);
  // Another tab of the same file keeps this one mounted: the recording goes on.
  return useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        unsaved && currentLocation.pathname !== nextLocation.pathname,
      [unsaved],
    ),
  );
}

/** Records or picks audio, lets the author listen to it, then saves it; a failed upload keeps it for another try. */
export function VoiceNoteComposer({
  fileId,
  canConfidential,
}: {
  readonly fileId: string;
  readonly canConfidential: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const format = useFormat();
  const digit = (value: string) => format.number(value);
  const { message } = App.useApp();
  const { add } = useVoiceNoteMutations(fileId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [refused, setRefused] = useState<AudioProblem | null>(null);
  const [isConfidential, setConfidential] = useState(false);
  const [progress, setProgress] = useState(0);
  /** After saving or discarding, the keyboard goes back to where it started. */
  const [refocus, setRefocus] = useState(false);

  const take = (file: Blob, filename: string, seconds: number | null) => {
    add.reset();
    setConfidential(false);
    setDraft({ file, filename, seconds, url: URL.createObjectURL(file) });
  };
  const recorder = useRecorder(({ file, filename, seconds }) => take(file, filename, seconds));
  const url = draft?.url;
  useEffect(() => (url ? () => URL.revokeObjectURL(url) : undefined), [url]);
  const recording = recorder.phase === 'recording';
  const blocker = useUnsavedGuard(recording || draft !== null);

  const save = ({ file, filename, seconds }: Draft) => {
    setProgress(0);
    add.mutate(
      {
        input: { file, filename, isConfidential, durationSeconds: seconds },
        onProgress: setProgress,
      },
      {
        onSuccess: () => {
          setDraft(null);
          setRefocus(true);
          void message.success(t('cases.voiceNotes.saved'));
        },
      },
    );
  };

  const problem = () => {
    if (recorder.problem) return t(`cases.voiceNotes.problem.${recorder.problem}`);
    return refused
      ? t(`cases.voiceNotes.refused.${refused}`, { max: format.number(MAX_MB) })
      : null;
  };
  const problemText = problem();
  const announcement = () => {
    if (recording) return t('cases.voiceNotes.recording');
    return draft ? t('cases.voiceNotes.ready') : '';
  };

  return (
    <Card data-testid="voice-composer">
      {/* Always there, so a screen reader hears it start, and stop by itself after 15 minutes. */}
      <div role="status" style={SR_ONLY}>
        {announcement()}
      </div>
      <Flex vertical gap={12}>
        {problemText ? (
          <Alert type="error" showIcon title={problemText} data-testid="voice-problem" />
        ) : null}
        {draft ? (
          <>
            {add.error ? <ApiErrorAlert error={add.error} /> : null}
            <Typography.Text strong>
              <Bdi>{draft.filename}</Bdi>
            </Typography.Text>
            <audio
              controls
              src={draft.url}
              aria-label={t('cases.voiceNotes.preview')}
              style={{ width: '100%' }}
              onLoadedMetadata={({ currentTarget }) => {
                const seconds = wholeSeconds(currentTarget.duration);
                setDraft((now) => (now?.seconds === null ? { ...now, seconds } : now));
              }}
              data-testid="voice-preview"
            />
            {canConfidential ? (
              <Checkbox
                checked={isConfidential}
                disabled={add.isPending}
                onChange={(event) => setConfidential(event.target.checked)}
                data-testid="voice-confidential"
              >
                {t('cases.notes.confidential')}
              </Checkbox>
            ) : null}
            {add.isPending ? (
              <Progress
                percent={Math.round(progress * 100)}
                format={(percent) => <Ltr>{format.number(percent ?? 0)}%</Ltr>}
                aria-label={t('cases.voiceNotes.uploading')}
              />
            ) : null}
            <Flex gap={8} wrap>
              <Button
                type="primary"
                autoFocus
                loading={add.isPending}
                onClick={() => save(draft)}
                data-testid="voice-save"
              >
                {t('common.actions.save')}
              </Button>
              <Button
                disabled={add.isPending}
                onClick={() => {
                  add.reset();
                  setDraft(null);
                  setRefocus(true);
                }}
                data-testid="voice-discard"
              >
                {t('cases.voiceNotes.discard')}
              </Button>
            </Flex>
          </>
        ) : recording ? (
          <Flex gap={12} wrap align="center">
            <Typography.Text strong>{t('cases.voiceNotes.recording')}</Typography.Text>
            <span role="timer" data-testid="voice-timer">
              <Ltr>
                {clock(recorder.seconds, digit)} / {clock(MAX_RECORDING_SECONDS, digit)}
              </Ltr>
            </span>
            <Button
              type="primary"
              danger
              autoFocus
              onClick={recorder.stop}
              data-testid="voice-stop"
            >
              {t('cases.voiceNotes.stop')}
            </Button>
            <Button
              onClick={() => {
                recorder.cancel();
                setRefocus(true);
              }}
              data-testid="voice-cancel"
            >
              {t('cases.voiceNotes.discard')}
            </Button>
          </Flex>
        ) : (
          <>
            <Flex gap={8} wrap>
              <Button
                type="primary"
                autoFocus={refocus}
                icon={<AudioOutlined aria-hidden />}
                loading={recorder.phase === 'requesting'}
                onClick={() => {
                  setRefused(null);
                  void recorder.start();
                }}
                data-testid="voice-record"
              >
                {t('cases.voiceNotes.record')}
              </Button>
              <Upload
                accept={ACCEPT_AUDIO}
                showUploadList={false}
                disabled={recorder.phase === 'requesting'}
                beforeUpload={(file) => {
                  const why = audioProblem(file);
                  recorder.clearProblem();
                  setRefused(why);
                  if (!why) take(file, file.name, null);
                  return false;
                }}
              >
                <Button
                  icon={<UploadOutlined aria-hidden />}
                  disabled={recorder.phase === 'requesting'}
                  data-testid="voice-upload"
                >
                  {t('cases.voiceNotes.upload')}
                </Button>
              </Upload>
            </Flex>
            <Typography.Text type="secondary">
              {t('cases.voiceNotes.hint', {
                minutes: format.number(MAX_RECORDING_SECONDS / 60),
                max: format.number(MAX_MB),
              })}
            </Typography.Text>
          </>
        )}
      </Flex>
      <ConfirmModal
        open={blocker.state === 'blocked'}
        danger
        title={t('cases.voiceNotes.leaveTitle')}
        confirmText={t('cases.voiceNotes.leave')}
        cancelText={t('cases.voiceNotes.stay')}
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      >
        {t('cases.voiceNotes.leaveBody')}
      </ConfirmModal>
    </Card>
  );
}
