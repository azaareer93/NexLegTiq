import { MAX_RECORDING_SECONDS } from '@nexlegtiq/shared-contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ACTIVITY_EVENT } from '../../auth';

/** What browsers can record, in order of preference: Opus in WebM (Chrome, Edge, Firefox) or Ogg, AAC in MP4 (Safari). */
const FORMATS = [
  ['audio/webm;codecs=opus', 'webm'],
  ['audio/ogg;codecs=opus', 'ogg'],
  ['audio/mp4', 'm4a'],
] as const;
/** Clear speech at about 7 MB for 15 minutes. */
const BITS_PER_SECOND = 64_000;
/** Talking is activity: a long recording must not end in the idle sign-out (D-053), which would lose it. */
const ACTIVITY_EVERY_MS = 30_000;

export type RecorderProblem = 'unsupported' | 'denied' | 'noDevice' | 'failed';
export interface Recording {
  readonly file: Blob;
  readonly filename: string;
  readonly seconds: number;
}

function problemOf(error: unknown): RecorderProblem {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'noDevice';
  return 'failed';
}

/** `voice-note-2026-12-23-10-30.webm`, in the device's time. */
function filenameOf(ext: string): string {
  const now = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short' });
  return `voice-note-${now.format(new Date()).replaceAll(/\D/g, '-')}.${ext}`;
}

/**
 * Records the microphone (D-291): `start` asks for permission, `stop` (or 15 minutes, or an unplugged microphone) hands
 * over what was recorded, `cancel` drops it. The microphone is released on every way out, leaving the page included.
 */
export function useRecorder(onRecorded: (recording: Recording) => void) {
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'recording'>('idle');
  const [problem, setProblem] = useState<RecorderProblem | null>(null);
  const [seconds, setSeconds] = useState(0);
  /** Ends the running session; `true` keeps the recording. */
  const end = useRef<((keep: boolean) => void) | null>(null);
  /** Changes when a session is over, so an answer to an old permission prompt is recognised. */
  const session = useRef(0);
  const deliver = useRef(onRecorded);
  useEffect(() => {
    deliver.current = onRecorded;
  });

  const cancel = useCallback(() => {
    session.current += 1;
    end.current?.(false);
    setPhase('idle');
  }, []);
  useEffect(() => cancel, [cancel]);

  const start = async (): Promise<void> => {
    setProblem(null);
    const format =
      typeof MediaRecorder === 'undefined'
        ? undefined
        : FORMATS.find(([type]) => MediaRecorder.isTypeSupported(type));
    // Absent outside HTTPS, whatever the types say.
    const devices = navigator.mediaDevices as MediaDevices | undefined;
    if (!format || !devices) {
      setProblem('unsupported');
      return;
    }
    session.current += 1;
    const mine = session.current;
    setPhase('requesting');
    let stream: MediaStream | null = null;
    try {
      stream = await devices.getUserMedia({ audio: true });
      if (session.current !== mine) {
        release(stream);
        return;
      }
      record(stream, format);
    } catch (error) {
      release(stream);
      if (session.current !== mine) return;
      setProblem(problemOf(error));
      setPhase('idle');
    }
  };

  const record = (stream: MediaStream, [mimeType, ext]: (typeof FORMATS)[number]) => {
    const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: BITS_PER_SECOND });
    const chunks: Blob[] = [];
    const startedAt = performance.now();
    const elapsed = () =>
      Math.min(MAX_RECORDING_SECONDS, Math.floor((performance.now() - startedAt) / 1000));
    let keep = true;
    let activityAt = startedAt;
    recorder.ondataavailable = ({ data }) => {
      if (data.size > 0) chunks.push(data);
    };
    // Also fired when the browser ends the recording itself: what was recorded until then is kept.
    recorder.onstop = () => {
      window.clearInterval(timer);
      release(stream);
      if (!keep) return;
      setPhase('idle');
      if (chunks.length === 0) {
        setProblem('failed');
        return;
      }
      deliver.current({
        file: new Blob(chunks, { type: mimeType }),
        filename: filenameOf(ext),
        seconds: Math.max(1, elapsed()),
      });
    };
    recorder.start();
    end.current = (kept) => {
      keep = keep && kept;
      if (recorder.state !== 'inactive') recorder.stop();
    };
    setSeconds(0);
    setPhase('recording');
    const timer = window.setInterval(() => {
      setSeconds(elapsed());
      if (performance.now() - activityAt >= ACTIVITY_EVERY_MS) {
        activityAt = performance.now();
        window.dispatchEvent(new Event(ACTIVITY_EVENT));
      }
      if (elapsed() >= MAX_RECORDING_SECONDS) end.current?.(true);
    }, 500);
  };

  return {
    phase,
    problem,
    seconds,
    start,
    stop: () => end.current?.(true),
    cancel,
    clearProblem: () => setProblem(null),
  };
}

const release = (stream: MediaStream | null) => stream?.getTracks().forEach((t) => t.stop());
