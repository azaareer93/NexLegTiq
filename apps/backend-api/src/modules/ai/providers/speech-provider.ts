/** One chunk of audio to transcribe: 16 kHz mono FLAC, at most `MAX_CHUNK_SECONDS` long (D-298). */
export interface SpeechChunk {
  readonly flac: Buffer;
  /** Its length in seconds, as ffprobe measured it. */
  readonly seconds: number;
}

/** What the provider heard in one chunk. */
export interface SpeechResult {
  readonly text: string;
  /** The BCP-47 tag the provider detected (or was given); null when it heard nothing. */
  readonly languageCode: string | null;
  /** Seconds the provider billed for the chunk (its own figure when it gives one, else the chunk's length). */
  readonly billedSeconds: number;
}

/**
 * A speech-to-text provider (D-298). Synchronous recognition only: the audio goes inline with the request and nothing is
 * stored at the provider (no bucket, no long-running operation). Errors are `ProviderUnavailableError` (worth another
 * attempt) or `ProviderRequestError` (final), as for the text providers.
 */
export interface SpeechProvider {
  readonly name: 'google-speech' | 'fake';
  /** The configured model name, kept on AiUsage. */
  readonly model: string;
  transcribe(
    chunk: SpeechChunk,
    languageCodes: readonly string[],
    signal: AbortSignal,
  ): Promise<SpeechResult>;
}

/** Google's synchronous `recognize` takes at most 60 s of audio (and 10 MB): chunks stay under it. */
export const MAX_CHUNK_SECONDS = 55;
