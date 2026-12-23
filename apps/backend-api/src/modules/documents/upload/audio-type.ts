import { VOICE_NOTE_EXTENSIONS } from '@nexlegtiq/shared-contracts';

import { extensionOf } from './file-type';
import type { SniffedType } from './file-type';

type Kind = (typeof VOICE_NOTE_EXTENSIONS)[number];

const MIME: Record<Kind, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
};

/** MP4 brands that audio-only recorders and phones write; HEIC, AVIF, QuickTime and M4V are not among them. */
const MP4_BRANDS = /^(M4A |M4B |mp41|mp42|isom|iso[2-9]|dash)$/;
const EBML = '\x1a\x45\xdf\xa3';

/** An MPEG audio frame header of layer III: sync bits, a real version, layer, bitrate and sample rate. */
function isMp3Frame(head: Buffer): boolean {
  if (head.length < 4) return false;
  const [sync = 0, version = 0, rates = 0] = head;
  return (
    sync === 0xff &&
    (version & 0xe0) === 0xe0 &&
    (version & 0x18) !== 0x08 &&
    (version & 0x06) === 0x02 &&
    (rates & 0xf0) !== 0xf0 &&
    (rates & 0x0c) !== 0x0c
  );
}

interface Head {
  readonly bytes: Buffer;
  /** The same bytes, one character each. */
  readonly text: string;
}

const isWebm = ({ text }: Head) =>
  // The track list comes first in what browsers record: an audio codec and no video one.
  text.startsWith(EBML) &&
  text.slice(0, 64).includes('webm') &&
  /A_(OPUS|VORBIS)/.test(text) &&
  !/V_(VP8|VP9|AV1|MPEG)/.test(text);
const isOgg = ({ text }: Head) =>
  text.startsWith('OggS') &&
  ['OpusHead', '\x01vorbis', 'Speex   ', '\x7fFLAC'].some((id) => text.includes(id)) &&
  !text.includes('\x80theora');
// shortcut: a video track whose header lies past the first 64 KiB is not seen (it only ever plays as audio); read the
// whole `moov` box if that matters.
const isM4a = ({ text }: Head) =>
  text.slice(4, 8) === 'ftyp' && MP4_BRANDS.test(text.slice(8, 12)) && !/hdlr.{8}vide/s.test(text);
const isWav = ({ text }: Head) => text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE';
const isMp3 = ({ bytes, text }: Head) =>
  (text.startsWith('ID3') && [2, 3, 4].includes(bytes[3] ?? 0)) || isMp3Frame(bytes);

const MATCHES: Record<Kind, (head: Head) => boolean> = {
  webm: isWebm,
  ogg: isOgg,
  m4a: isM4a,
  wav: isWav,
  mp3: isMp3,
};

/**
 * The type of a voice note judged by its leading bytes, never by its name or the browser's Content-Type (D-291): one of
 * the accepted audio containers, matching the name's extension; anything else is refused (null → 415 VAL-005).
 */
export function sniffAudioType(head: Buffer, filename: string): SniffedType | null {
  const kind = VOICE_NOTE_EXTENSIONS.find((ext) => ext === extensionOf(filename));
  const matches = kind && MATCHES[kind]({ bytes: head, text: head.toString('latin1') });
  return matches ? { ext: kind, mimeType: MIME[kind] } : null;
}
