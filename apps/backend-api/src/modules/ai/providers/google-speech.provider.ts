import { postJson } from './http-provider';
import type { SpeechChunk, SpeechProvider, SpeechResult } from './speech-provider';

export interface GoogleSpeechConfig {
  readonly apiKey: string;
  readonly project: string;
  /** e.g. `https://eu-speech.googleapis.com`, matching `location`. */
  readonly endpoint: string;
  /** e.g. `eu` (multi-region, D-021). */
  readonly location: string;
  readonly model: string;
}

/** One chunk's request: under a minute of audio, so it answers in seconds. */
const TIMEOUT_MS = 60_000;

interface RecognizeResponse {
  results?: {
    alternatives?: { transcript?: string }[];
    languageCode?: string;
  }[];
  metadata?: { totalBilledDuration?: string };
}

/**
 * Cloud Speech-to-Text v2 `recognize` (D-298): one chunk inline (base64 FLAC), the implicit recognizer `_` of the
 * configured location and model, the API key in the `x-goog-api-key` header (never the URL). The provider keeps
 * neither audio nor transcript unless data logging is switched on for the project, which it must not be.
 */
export class GoogleSpeechProvider implements SpeechProvider {
  readonly name = 'google-speech' as const;
  readonly model: string;

  constructor(private readonly config: GoogleSpeechConfig) {
    this.model = config.model;
  }

  async transcribe(
    chunk: SpeechChunk,
    languageCodes: readonly string[],
    signal: AbortSignal,
  ): Promise<SpeechResult> {
    const { project, location, endpoint, apiKey } = this.config;
    const recognizer = `projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/recognizers/_`;
    const body = (await postJson('google-speech', `${endpoint}/v2/${recognizer}:recognize`, {
      headers: { 'x-goog-api-key': apiKey },
      body: {
        config: {
          autoDecodingConfig: {},
          languageCodes,
          model: this.model,
          features: { enableAutomaticPunctuation: true },
        },
        content: chunk.flac.toString('base64'),
      },
      signal,
      timeoutMs: TIMEOUT_MS,
    })) as RecognizeResponse;
    return parseRecognize(body, chunk.seconds);
  }
}

/** The chunk's text (its results in order), the language most of it was in, and the billed seconds. */
export function parseRecognize(body: RecognizeResponse, chunkSeconds: number): SpeechResult {
  const results = body.results ?? [];
  const parts = results
    .map((result) => ({
      text: result.alternatives?.[0]?.transcript?.trim() ?? '',
      language: result.languageCode ?? null,
    }))
    .filter((part) => part.text.length > 0);
  return {
    text: parts.map((part) => part.text).join(' '),
    languageCode: mostWords(parts),
    billedSeconds: billed(body.metadata?.totalBilledDuration) ?? Math.ceil(chunkSeconds),
  };
}

/** Google's `Duration` JSON ("12.5s") in whole seconds, rounded up; null when absent or unreadable. */
function billed(duration: string | undefined): number | null {
  const match = duration?.match(/^(\d+(?:\.\d+)?)s$/);
  return match ? Math.ceil(Number(match[1])) : null;
}

/** The language of the most words; ties go to the first one heard. */
export function mostWords(
  parts: readonly { readonly text: string; readonly language: string | null }[],
): string | null {
  const words = new Map<string, number>();
  for (const { text, language } of parts) {
    if (!language) continue;
    words.set(language, (words.get(language) ?? 0) + text.split(/\s+/).length);
  }
  let best: string | null = null;
  for (const [language, count] of words) {
    if (best === null || count > (words.get(best) ?? 0)) best = language;
  }
  return best;
}
