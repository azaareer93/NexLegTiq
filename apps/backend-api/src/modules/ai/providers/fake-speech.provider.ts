import type { SpeechChunk, SpeechProvider, SpeechResult } from './speech-provider';

/**
 * Deterministic transcripts for tests and local development (`SPEECH_PROVIDER=fake`, never in production): one line per
 * chunk naming its length, in the first language asked for. No network.
 */
export class FakeSpeechProvider implements SpeechProvider {
  readonly name = 'fake' as const;
  readonly model = 'fake-speech';
  transcribe(
    chunk: SpeechChunk,
    languageCodes: readonly string[],
    signal: AbortSignal,
  ): Promise<SpeechResult> {
    signal.throwIfAborted();
    const languageCode = languageCodes[0] ?? null;
    const words = languageCode?.startsWith('ar') ? 'ملاحظة صوتية تجريبية' : 'fake voice note';
    return Promise.resolve({
      text: `${words} (${Math.round(chunk.seconds)}s)`,
      languageCode,
      billedSeconds: Math.ceil(chunk.seconds),
    });
  }
}
