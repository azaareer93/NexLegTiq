import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

import { prepareAudio, UndecodableAudioError } from './audio-chunks';

const run = promisify(execFile);
const signal = new AbortController().signal;

/** `seconds` of a tone in `format` (webm = Opus, as the recorder makes; mp3; wav), made by ffmpeg itself. */
async function tone(seconds: number, format: 'webm' | 'mp3' | 'wav'): Promise<Buffer> {
  const codec = { webm: ['-c:a', 'libopus'], mp3: ['-c:a', 'libmp3lame'], wav: [] }[format];
  const { stdout } = await run(
    'ffmpeg',
    [
      ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi'],
      ...['-i', `sine=frequency=440:duration=${seconds}`, ...codec, '-f', format, 'pipe:1'],
    ],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout;
}

const workingFolders = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith('nlq-speech-')).length;

/** The real ffmpeg and ffprobe, as the worker image has them (D-298). */
describe('prepareAudio (ffmpeg)', () => {
  it('should cut a recording into 55-second FLAC chunks with their lengths, and clean up', async () => {
    const before = await workingFolders();
    const prepared = await prepareAudio(await tone(130, 'webm'), { maxSeconds: 1800, signal });
    try {
      expect(Math.round(prepared.seconds)).toBe(130);
      expect(prepared.chunkCount).toBe(3);
      const chunks = await Promise.all([0, 1, 2].map((index) => prepared.chunk(index)));
      expect(chunks.map((chunk) => Math.round(chunk.seconds))).toEqual([55, 55, 20]);
      for (const chunk of chunks) {
        expect(chunk.flac.subarray(0, 4).toString('latin1')).toBe('fLaC');
        // Well under the provider's 10 MB a request.
        expect(chunk.flac.length).toBeLessThan(2 * 1024 * 1024);
      }
      await expect(prepared.chunk(3)).rejects.toThrow(RangeError);
    } finally {
      await prepared.dispose();
    }
    expect(await workingFolders()).toBe(before);
  }, 60_000);

  it('should read MP3 and WAV too, and stop at the maximum without cutting anything', async () => {
    for (const format of ['mp3', 'wav'] as const) {
      const prepared = await prepareAudio(await tone(5, format), { maxSeconds: 1800, signal });
      expect(prepared.chunkCount).toBe(1);
      await prepared.dispose();
    }
    const long = await prepareAudio(await tone(70, 'webm'), { maxSeconds: 60, signal });
    expect(long.seconds).toBeGreaterThan(60);
    expect(long.chunkCount).toBe(0);
    await long.dispose();
  }, 60_000);

  it('should refuse bytes that are not audio, and leave no folder behind', async () => {
    const before = await workingFolders();
    await expect(
      prepareAudio(Buffer.from('not audio at all'), { maxSeconds: 60, signal }),
    ).rejects.toBeInstanceOf(UndecodableAudioError);
    expect(await workingFolders()).toBe(before);
  });
});
