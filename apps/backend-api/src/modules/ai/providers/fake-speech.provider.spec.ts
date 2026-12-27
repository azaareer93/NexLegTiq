import { FakeSpeechProvider } from './fake-speech.provider';

describe('FakeSpeechProvider (D-298)', () => {
  const provider = new FakeSpeechProvider();
  const signal = new AbortController().signal;

  it('should answer in the first language asked for and bill whole seconds', async () => {
    await expect(
      provider.transcribe({ flac: Buffer.from('x'), seconds: 54.6 }, ['ar-PS', 'en-US'], signal),
    ).resolves.toEqual({
      text: 'ملاحظة صوتية تجريبية (55s)',
      languageCode: 'ar-PS',
      billedSeconds: 55,
    });
    await expect(
      provider.transcribe({ flac: Buffer.from('x'), seconds: 3.2 }, ['en-US'], signal),
    ).resolves.toEqual({ text: 'fake voice note (3s)', languageCode: 'en-US', billedSeconds: 4 });
    await expect(
      provider.transcribe({ flac: Buffer.from('x'), seconds: 1 }, [], signal),
    ).resolves.toMatchObject({ languageCode: null, text: 'fake voice note (1s)' });
  });

  it('should stop when the job is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      provider.transcribe({ flac: Buffer.from('x'), seconds: 1 }, ['en-US'], controller.signal),
    ).rejects.toThrow();
  });
});
