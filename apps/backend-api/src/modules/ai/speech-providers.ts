import { Injectable } from '@nestjs/common';

import { AiFinalException } from './ai-providers';
import { CircuitBreaker } from './circuit-breaker';
import { ProviderRequestError, ProviderUnavailableError } from './providers/ai-provider';
import { FakeSpeechProvider } from './providers/fake-speech.provider';
import { GoogleSpeechProvider } from './providers/google-speech.provider';
import type { SpeechChunk, SpeechProvider, SpeechResult } from './providers/speech-provider';
import { AppException } from '../../common/errors/app.exception';
import { AppConfig } from '../../config/app-config';
import type { SpeechConfig } from '../../config/app-config';

/** The languages a caller may ask a voice note to be heard in (D-298); AUTO lets the provider pick between both. */
export type TranscriptionLanguage = 'AUTO' | 'AR' | 'EN';

/**
 * The speech-to-text provider of voice note transcription (D-298), behind a circuit breaker; `SPEECH_PROVIDER=none` →
 * not configured (AI-001 before anything is queued). No fallback: a second provider would be another sub-processor
 * (D-220), and the owner chose one. Errors as the text providers (D-130): unavailable → AI-002 (rate limited) or
 * AI-001, retried by the worker; refused → final AI-003 (too large) or AI-001.
 */
@Injectable()
export class SpeechProviders {
  private readonly link: { provider: SpeechProvider; breaker: CircuitBreaker } | null;
  readonly config: SpeechConfig | null;

  constructor(config: AppConfig) {
    this.config = config.speech;
    const provider = build(this.config);
    this.link = provider && { provider, breaker: new CircuitBreaker() };
  }

  get configured(): boolean {
    return this.link !== null;
  }

  /** `name` and `model` for AiUsage; null when off. */
  get provider(): Pick<SpeechProvider, 'name' | 'model'> | null {
    return this.link?.provider ?? null;
  }

  /** The locales sent for a note: one for AR or EN, both for AUTO (the provider keeps the one it hears). */
  languageCodes(language: TranscriptionLanguage): readonly string[] {
    const codes = this.config?.languages;
    if (!codes) return [];
    return language === 'AUTO' ? [codes.AR, codes.EN] : [codes[language]];
  }

  async transcribe(
    chunk: SpeechChunk,
    languageCodes: readonly string[],
    signal: AbortSignal,
  ): Promise<SpeechResult> {
    const link = this.link;
    if (!link) throw new AiFinalException('AI-001', 'No speech provider is configured');
    if (!link.breaker.allow()) throw new AppException('AI-001', 'Speech provider unavailable');
    try {
      const result = await link.provider.transcribe(chunk, languageCodes, signal);
      link.breaker.succeeded();
      return result;
    } catch (error) {
      if (error instanceof ProviderUnavailableError) {
        link.breaker.failed();
        throw error.reason === 'rate-limited'
          ? new AppException('AI-002', 'Speech provider rate limited')
          : new AppException('AI-001', 'Speech provider unavailable');
      }
      link.breaker.release();
      if (error instanceof ProviderRequestError) {
        // Refused: a bad key, a wrong project or model, audio it would not take — another attempt would not help.
        throw error.tooLarge || error.status === 413
          ? new AiFinalException('AI-003', 'Audio too large for the speech provider')
          : new AiFinalException('AI-001', 'The speech provider refused the request');
      }
      throw error;
    }
  }
}

function build(config: SpeechConfig | null): SpeechProvider | null {
  if (!config) return null;
  if (config.provider === 'fake') return new FakeSpeechProvider();
  if (!config.google) return null;
  return new GoogleSpeechProvider({ ...config.google, model: config.model });
}
