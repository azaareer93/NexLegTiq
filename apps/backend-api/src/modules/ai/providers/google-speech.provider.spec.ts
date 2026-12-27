import { ProviderRequestError, ProviderUnavailableError } from './ai-provider';
import { GoogleSpeechProvider, mostWords, parseRecognize } from './google-speech.provider';

const CONFIG = {
  apiKey: 'test-key',
  project: 'nexlegtiq-test',
  endpoint: 'https://eu-speech.googleapis.com',
  location: 'eu',
  model: 'chirp_3',
};
const CHUNK = { flac: Buffer.from('fLaC-audio'), seconds: 55 };

/** A `recognize` answer as Speech-to-Text v2 gives it (recorded shape, text made up). */
const RECORDED = {
  results: [
    {
      alternatives: [{ transcript: 'أجّلت المحكمة الجلسة إلى يوم الأحد', confidence: 0.91 }],
      resultEndOffset: '6.240s',
      languageCode: 'ar-ps',
    },
    {
      alternatives: [{ transcript: ' and the expert report is due ', confidence: 0.88 }],
      resultEndOffset: '9.100s',
      languageCode: 'en-us',
    },
    { alternatives: [{ transcript: '' }], languageCode: 'en-us' },
    {
      alternatives: [{ transcript: 'قبل ذلك بأسبوع' }],
      resultEndOffset: '12.800s',
      languageCode: 'ar-ps',
    },
  ],
  metadata: { requestId: 'r-1', totalBilledDuration: '13.2s' },
};

const respond = (body: unknown, status = 200) =>
  jest.spyOn(global, 'fetch').mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

describe('GoogleSpeechProvider (D-298)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('should send one chunk inline to the EU recognizer, the key in a header, and read the answer', async () => {
    const fetch = respond(RECORDED);
    const result = await new GoogleSpeechProvider(CONFIG).transcribe(
      CHUNK,
      ['ar-PS', 'en-US'],
      new AbortController().signal,
    );
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(
      'https://eu-speech.googleapis.com/v2/projects/nexlegtiq-test/locations/eu/recognizers/_:recognize',
    );
    expect(String(url)).not.toContain('test-key');
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('test-key');
    expect(JSON.parse(String(init?.body))).toEqual({
      config: {
        autoDecodingConfig: {},
        languageCodes: ['ar-PS', 'en-US'],
        model: 'chirp_3',
        features: { enableAutomaticPunctuation: true },
      },
      content: CHUNK.flac.toString('base64'),
    });
    expect(result).toEqual({
      text: 'أجّلت المحكمة الجلسة إلى يوم الأحد and the expert report is due قبل ذلك بأسبوع',
      languageCode: 'ar-ps',
      billedSeconds: 14,
    });
  });

  it('should sort failures as the text providers do: 429 and 5xx unavailable, other 4xx refused', async () => {
    const provider = new GoogleSpeechProvider(CONFIG);
    const signal = new AbortController().signal;
    respond({ error: { code: 429 } }, 429);
    await expect(provider.transcribe(CHUNK, ['en-US'], signal)).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
    respond({ error: { code: 503 } }, 503);
    await expect(provider.transcribe(CHUNK, ['en-US'], signal)).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
    respond({ error: { code: 403, message: 'API key not valid' } }, 403);
    await expect(provider.transcribe(CHUNK, ['en-US'], signal)).rejects.toBeInstanceOf(
      ProviderRequestError,
    );
  });

  it('should bill the chunk length when Google gives no figure, and hear nothing in silence', () => {
    expect(parseRecognize({}, 54.2)).toEqual({ text: '', languageCode: null, billedSeconds: 55 });
    expect(parseRecognize({ metadata: { totalBilledDuration: '7s' } }, 7).billedSeconds).toBe(7);
  });

  it('should keep the language most of the words were in, the first heard on a tie', () => {
    expect(
      mostWords([
        { text: 'one two three', language: 'en-us' },
        { text: 'واحد اثنان', language: 'ar-ps' },
      ]),
    ).toBe('en-us');
    expect(
      mostWords([
        { text: 'واحد', language: 'ar-ps' },
        { text: 'one', language: 'en-us' },
      ]),
    ).toBe('ar-ps');
    expect(mostWords([{ text: 'x', language: null }])).toBeNull();
  });
});
