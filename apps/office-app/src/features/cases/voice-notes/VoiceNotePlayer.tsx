import { DownloadOutlined, PlayCircleOutlined } from '@ant-design/icons';
import type { DownloadLink, VoiceNote } from '@nexlegtiq/shared-contracts';
import { useApiErrorHandler } from '@nexlegtiq/shared-ui';
import { App, Button, Flex, Typography } from 'antd';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useVoiceNoteMutations } from './use-voice-notes';

/**
 * Plays a scanned voice note from a short-lived link asked for on demand (each one is audited). A link that ran out while
 * the player was open is renewed, and playback goes on where it stopped; audio this browser cannot play is offered
 * as a download.
 */
export function VoiceNotePlayer({
  fileId,
  note,
  label,
}: {
  readonly fileId: string;
  readonly note: VoiceNote;
  readonly label: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { notify } = useApiErrorHandler();
  const { message } = App.useApp();
  const { link } = useVoiceNoteMutations(fileId);
  const [source, setSource] = useState<(DownloadLink & { readonly expiresAt: number }) | null>(
    null,
  );
  const [unplayable, setUnplayable] = useState(false);
  /** Where to go on after the link was renewed, in seconds. */
  const resumeAt = useRef(0);
  /** Browsers write recordings without their length: seeking far past the end makes the player find it. */
  const measuring = useRef(false);

  const load = () =>
    link.mutate(note.id, {
      onSuccess: (fresh) => setSource({ ...fresh, expiresAt: Date.now() + fresh.expiresIn * 1000 }),
      onError: (error) => {
        // Back to the play button, which goes on from the same place.
        setSource(null);
        notify(error);
      },
    });

  if (!source) {
    return (
      <Button
        size="small"
        icon={<PlayCircleOutlined aria-hidden />}
        loading={link.isPending}
        onClick={load}
        aria-label={t('cases.voiceNotes.playNamed', { name: label })}
        data-testid={`voice-play-${note.id}`}
      >
        {t('cases.voiceNotes.play')}
      </Button>
    );
  }
  if (unplayable) {
    return (
      <Flex gap={8} wrap align="center">
        <Typography.Text type="secondary" role="alert">
          {t('cases.voiceNotes.unplayable')}
        </Typography.Text>
        <Button
          size="small"
          icon={<DownloadOutlined aria-hidden />}
          href={source.downloadUrl}
          rel="noreferrer"
          data-testid={`voice-download-${note.id}`}
        >
          {t('cases.voiceNotes.download')}
        </Button>
      </Flex>
    );
  }
  return (
    // Voice notes have no captions; their transcription is a later feature (D-291).
    <audio
      ref={focusPlayer}
      controls
      autoPlay
      src={source.downloadUrl}
      aria-label={label}
      style={{ width: '100%' }}
      onLoadedMetadata={({ currentTarget: audio }) => {
        measuring.current = audio.duration === Infinity;
        audio.currentTime = measuring.current ? 1e101 : resumeAt.current;
      }}
      onDurationChange={({ currentTarget: audio }) => {
        if (!measuring.current || audio.duration === Infinity) return;
        measuring.current = false;
        audio.currentTime = resumeAt.current;
        void audio.play().catch(() => undefined);
      }}
      onError={({ currentTarget: audio }) => {
        if (audio.error?.code !== MediaError.MEDIA_ERR_NETWORK && Date.now() < source.expiresAt) {
          setUnplayable(true);
          return;
        }
        // Seeking to the end to measure it is not a place to go on from.
        if (!measuring.current) resumeAt.current = audio.currentTime;
        if (Date.now() < source.expiresAt) {
          setSource(null);
          void message.error(t('cases.voiceNotes.interrupted'));
        } else load();
      }}
      data-testid={`voice-audio-${note.id}`}
    />
  );
}

/** The play button the keyboard was on is gone: go on at the player. */
const focusPlayer = (audio: HTMLAudioElement | null) => audio?.focus();
