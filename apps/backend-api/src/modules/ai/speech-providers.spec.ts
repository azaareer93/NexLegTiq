import { ProviderRequestError, ProviderUnavailableError } from './providers/ai-provider';
import { SpeechProviders } from './speech-providers';
import { AppConfig } from '../../config/app-config';
import { testEnv } from '../../config/env.fixture';
import { parseEnv } from '../../config/env.schema';

const config = (env: Record<string, string> = {}) =>
  new AppConfig(parseEnv(testEnv({ NODE_ENV: 'test', ...env })));
const CHUNK = { flac: Buffer.from('x'), seconds: 12 };
const signal = new AbortController().signal;

describe('SpeechProviders (D-298)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('should be off by default, refuse to transcribe then, and need a key and project for Google', async () => {
    const off = new SpeechProviders(config());
    expect(off.configured).toBe(false);
    expect(off.languageCodes('AUTO')).toEqual([]);
    await expect(off.transcribe(CHUNK, ['en-US'], signal)).rejects.toMatchObject({
      code: 'AI-001',
    });
    expect(() => config({ SPEECH_PROVIDER: 'google' })).toThrow(/GOOGLE_SPEECH_CREDENTIALS/);
    const google = new SpeechProviders(
      config({
        SPEECH_PROVIDER: 'google',
        GOOGLE_SPEECH_CREDENTIALS: 'key-1',
        GOOGLE_SPEECH_PROJECT: 'nexlegtiq-prod',
      }),
    );
    expect(google.provider).toEqual(
      expect.objectContaining({ name: 'google-speech', model: 'chirp_3' }),
    );
  });

  it('should send both languages for AUTO and one for AR or EN', () => {
    const fake = new SpeechProviders(config({ SPEECH_PROVIDER: 'fake' }));
    expect(fake.languageCodes('AUTO')).toEqual(['ar-PS', 'en-US']);
    expect(fake.languageCodes('AR')).toEqual(['ar-PS']);
    expect(fake.languageCodes('EN')).toEqual(['en-US']);
  });

  it('should map provider failures to AI codes: unavailable retried, refused final', async () => {
    const speech = new SpeechProviders(config({ SPEECH_PROVIDER: 'fake' }));
    const fake = (speech as unknown as { link: { provider: { transcribe: jest.Mock } } }).link
      .provider;
    const transcribe = jest.spyOn(fake, 'transcribe');
    transcribe.mockRejectedValueOnce(
      new ProviderUnavailableError('google-speech', 'rate-limited', 429),
    );
    await expect(speech.transcribe(CHUNK, ['en-US'], signal)).rejects.toMatchObject({
      code: 'AI-002',
    });
    transcribe.mockRejectedValueOnce(new ProviderUnavailableError('google-speech', 'timeout'));
    await expect(speech.transcribe(CHUNK, ['en-US'], signal)).rejects.toMatchObject({
      code: 'AI-001',
    });
    transcribe.mockRejectedValueOnce(new ProviderRequestError('google-speech', 400, true));
    await expect(speech.transcribe(CHUNK, ['en-US'], signal)).rejects.toMatchObject({
      code: 'AI-003',
    });
    transcribe.mockRejectedValueOnce(new ProviderRequestError('google-speech', 403, false));
    await expect(speech.transcribe(CHUNK, ['en-US'], signal)).rejects.toMatchObject({
      code: 'AI-001',
    });
    await expect(speech.transcribe(CHUNK, ['en-US'], signal)).resolves.toMatchObject({
      text: 'fake voice note (12s)',
      billedSeconds: 12,
    });
  });
});
