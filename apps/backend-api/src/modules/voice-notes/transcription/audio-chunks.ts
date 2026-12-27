import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { MAX_CHUNK_SECONDS } from '../../ai/providers/speech-provider';
import type { SpeechChunk } from '../../ai/providers/speech-provider';

const execute = promisify(execFile);

/** ffmpeg could not read the audio as audio (a broken or mislabelled file): no retry would help. */
export class UndecodableAudioError extends Error {
  constructor(options?: ErrorOptions) {
    super('The audio could not be decoded', options);
    this.name = 'UndecodableAudioError';
  }
}

/** The audio, ready to send: its length and its chunks, read one at a time (a long note never sits whole in memory). */
export interface PreparedAudio {
  /** Length in seconds as ffprobe measured it (the browser's figure is display data only, D-291). */
  readonly seconds: number;
  readonly chunkCount: number;
  chunk(index: number): Promise<SpeechChunk>;
  /** Deletes the working folder; call it in a `finally`. */
  dispose(): Promise<void>;
}

/**
 * Turns a voice note's audio into what the speech provider takes (D-298): ffmpeg decodes the first audio track (WebM,
 * Ogg, MP4, MP3, WAV — the types D-291 lets in) to 16 kHz mono FLAC, at most `maxSeconds + 1` of it, ffprobe measures it,
 * and ffmpeg cuts it into `MAX_CHUNK_SECONDS` chunks. A note longer than `maxSeconds` comes back with its length and no
 * chunks, for the caller to refuse. The tools run with only PATH in their environment (they read user audio).
 * Shortcut: chunks are cut on time, not on silence, so a word on a boundary may be split.
 */
export async function prepareAudio(
  audio: Buffer,
  { maxSeconds, signal }: { readonly maxSeconds: number; readonly signal: AbortSignal },
): Promise<PreparedAudio> {
  const folder = await mkdtemp(join(tmpdir(), 'nlq-speech-'));
  const dispose = () => rm(folder, { recursive: true, force: true });
  try {
    const input = join(folder, 'in');
    const whole = join(folder, 'audio.flac');
    await writeFile(input, audio);
    await ffmpeg(
      [
        ...['-i', input, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000'],
        ...['-sample_fmt', 's16', '-c:a', 'flac', '-t', `${maxSeconds + 1}`, whole],
      ],
      signal,
      true,
    );
    const seconds = await duration(whole, signal);
    if (seconds > maxSeconds || seconds <= 0) {
      return {
        seconds,
        chunkCount: 0,
        chunk: () => Promise.reject(new RangeError('no chunk')),
        dispose,
      };
    }
    await ffmpeg(
      [
        ...['-i', whole, '-f', 'segment', '-segment_time', `${MAX_CHUNK_SECONDS}`],
        ...['-c:a', 'flac', join(folder, 'chunk-%04d.flac')],
      ],
      signal,
      false,
    );
    const names = (await readdir(folder)).filter((name) => name.startsWith('chunk-')).sort();
    return {
      seconds,
      chunkCount: names.length,
      chunk: async (index) => {
        const name = names[index];
        if (name === undefined) throw new RangeError(`no chunk ${index}`);
        return {
          flac: await readFile(join(folder, name)),
          // The segment muxer writes no length into a chunk: every chunk but the last is a full one.
          seconds:
            index < names.length - 1
              ? MAX_CHUNK_SECONDS
              : Math.max(0, seconds - MAX_CHUNK_SECONDS * (names.length - 1)),
        };
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function ffmpeg(args: string[], signal: AbortSignal, decoding: boolean): Promise<void> {
  try {
    await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], signal);
  } catch (error) {
    // Only the first pass reads the upload: its failure means the bytes are not audio ffmpeg can decode.
    if (decoding && !signal.aborted && hasExitCode(error)) {
      throw new UndecodableAudioError({ cause: error });
    }
    throw error;
  }
}

/** The length of a FLAC file in seconds (0 when ffprobe gives none). */
async function duration(path: string, signal: AbortSignal): Promise<number> {
  const { stdout } = await run(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
    signal,
  );
  const seconds = Number.parseFloat(stdout.trim());
  return Number.isFinite(seconds) ? seconds : 0;
}

function run(
  command: string,
  args: string[],
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return execute(command, args, {
    signal,
    env: { PATH: process.env['PATH'] ?? '' },
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
}

/** The tool ran and exited non-zero (a missing binary is ENOENT instead: an ops problem, retried and logged). */
const hasExitCode = (error: unknown): boolean =>
  typeof (error as { code?: unknown }).code === 'number';
