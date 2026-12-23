import { MAX_UPLOAD_BYTES, VOICE_NOTE_EXTENSIONS } from '@nexlegtiq/shared-contracts';

export const ACCEPT_AUDIO = VOICE_NOTE_EXTENSIONS.map((ext) => `.${ext}`).join(',');

export type AudioProblem = 'type' | 'size' | 'empty';

/** Why a picked file cannot be a voice note, or null when it can; the API judges its bytes again (D-291). */
export function audioProblem(file: {
  readonly name: string;
  readonly size: number;
}): AudioProblem | null {
  const ext = /\.([^.]+)$/.exec(file.name.toLowerCase())?.[1] ?? '';
  if (!(VOICE_NOTE_EXTENSIONS as readonly string[]).includes(ext)) return 'type';
  if (file.size === 0) return 'empty';
  return file.size > MAX_UPLOAD_BYTES ? 'size' : null;
}

/** What `<audio>` read as the length, in whole seconds the API takes; null when it is unknown (`Infinity`) or absurd. */
export const wholeSeconds = (duration: number): number | null =>
  Number.isFinite(duration) && duration > 0 && duration <= 86_400
    ? Math.max(1, Math.round(duration))
    : null;

/** `m:ss`, or `h:mm:ss` from an hour; `digit` writes each one in the user's numerals. */
export function clock(seconds: number, digit: (value: string) => string): string {
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const two = (n: number) => String(n).padStart(2, '0');
  return (h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`).replaceAll(/\d/g, digit);
}
