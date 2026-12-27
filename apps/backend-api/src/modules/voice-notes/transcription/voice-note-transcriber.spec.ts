import { Readable } from 'node:stream';

import type { PinoLogger } from 'nestjs-pino';

import { prepareAudio, UndecodableAudioError } from './audio-chunks';
import type { TranscriptionAccess } from './transcription-access';
import { VoiceNoteTranscriber } from './voice-note-transcriber';
import { AppException } from '../../../common/errors/app.exception';
import type { StorageService } from '../../../common/storage/storage.service';
import type { PrismaService } from '../../../database/prisma.service';
import { AiJobRegistry } from '../../ai/ai-job-registry';
import type { AiUsageRecorder } from '../../ai/ai-usage';
import type { SpeechResult } from '../../ai/providers/speech-provider';
import type { SpeechProviders } from '../../ai/speech-providers';
import type { EntitlementsService } from '../../subscriptions/entitlements.service';

jest.mock('./audio-chunks', () => ({
  ...jest.requireActual<object>('./audio-chunks'),
  prepareAudio: jest.fn(),
}));

const NOTE = '01920000-0000-7000-8000-0000000009a1';
const JOB = '01920000-0000-7000-8000-0000000009b1';
const DATA = { voiceNoteId: NOTE, language: 'AUTO', aiJobId: JOB };
const CONTEXT = { aiJobId: JOB, userId: 'u1', signal: new AbortController().signal };

function setup({
  note = { storageKey: 'o1/f1/v1/a.webm', status: 'READY', isConfidential: false } as object | null,
  seconds = 120,
  chunks = 3,
  maxSeconds = 1800,
} = {}) {
  const dispose = jest.fn();
  jest.mocked(prepareAudio).mockResolvedValue({
    seconds,
    chunkCount: chunks,
    chunk: (index: number) => Promise.resolve({ flac: Buffer.from(`c${index}`), seconds: 40 }),
    dispose,
  });
  const voiceNote = {
    findFirst: jest.fn().mockResolvedValue(note),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const speech = {
    config: { maxSeconds, pricePerMinute: 0.016 },
    provider: { name: 'fake', model: 'fake-speech' },
    languageCodes: jest.fn(() => ['ar-PS', 'en-US']),
    transcribe: jest.fn(async (chunk: { flac: Buffer }): Promise<SpeechResult> => {
      const index = Number(chunk.flac.toString().slice(1));
      return {
        text: index === 1 ? 'and the report' : `جلسة ${index}`,
        languageCode: index === 1 ? 'en-US' : 'ar-PS',
        billedSeconds: 40,
      };
    }),
  };
  const usage = { record: jest.fn() };
  const access = { assertEnabled: jest.fn() };
  const entitlements = { assertTranscriptionSeconds: jest.fn() };
  const registry = new AiJobRegistry();
  const transcriber = new VoiceNoteTranscriber(
    registry,
    access as unknown as TranscriptionAccess,
    speech as unknown as SpeechProviders,
    entitlements as unknown as EntitlementsService,
    {
      getStream: jest.fn(async () => Readable.from([Buffer.from('audio')])),
    } as unknown as StorageService,
    { db: { voiceNote } } as unknown as PrismaService,
    usage as unknown as AiUsageRecorder,
    { setContext: jest.fn(), warn: jest.fn() } as unknown as PinoLogger,
  );
  transcriber.onModuleInit();
  return { transcriber, registry, voiceNote, speech, usage, access, entitlements, dispose };
}

describe('VoiceNoteTranscriber (D-298)', () => {
  afterEach(() => jest.clearAllMocks());

  it('should transcribe every chunk in order, store DONE and record the billed seconds once', async () => {
    const { registry, voiceNote, usage, entitlements, access, dispose } = setup();
    const run = registry.get('transcribe-voice-note');
    await expect(run?.(DATA, CONTEXT)).resolves.toEqual({ voiceNoteId: NOTE, seconds: 120 });
    expect(access.assertEnabled).toHaveBeenCalled();
    expect(entitlements.assertTranscriptionSeconds).toHaveBeenCalledWith(120);
    expect(voiceNote.findFirst.mock.calls[0]?.[0].where).toEqual({
      id: NOTE,
      transcriptStatus: 'PENDING',
      transcriptJobId: JOB,
    });
    const update = voiceNote.updateMany.mock.calls[0]?.[0];
    expect(update.where).toEqual({ id: NOTE, transcriptStatus: 'PENDING', transcriptJobId: JOB });
    expect(update.data).toMatchObject({
      transcriptStatus: 'DONE',
      transcriptText: 'جلسة 0 and the report جلسة 2',
      transcriptLanguage: 'ar-PS',
      transcriptSeconds: 120,
      transcriptErrorCode: null,
    });
    expect(usage.record).toHaveBeenCalledTimes(1);
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: 'TRANSCRIPTION',
        succeeded: true,
        audioSeconds: 120,
        costUsd: '0.032000',
        userId: 'u1',
      }),
    );
    expect(dispose).toHaveBeenCalled();
  });

  it('should do nothing for a note no longer PENDING for this job', async () => {
    const { transcriber, speech, usage } = setup({ note: null });
    await expect(transcriber.run(DATA, CONTEXT)).resolves.toEqual({});
    expect(speech.transcribe).not.toHaveBeenCalled();
    expect(usage.record).not.toHaveBeenCalled();
  });

  it('should refuse a confidential note, one not clean, and audio too long or over the minutes left', async () => {
    await expect(
      setup({
        note: { storageKey: 'k', status: 'READY', isConfidential: true },
      }).transcriber.run(DATA, CONTEXT),
    ).rejects.toMatchObject({ code: 'BIZ-036' });
    await expect(
      setup({ note: { storageKey: 'k', status: 'FAILED', isConfidential: false } }).transcriber.run(
        DATA,
        CONTEXT,
      ),
    ).rejects.toMatchObject({ code: 'BIZ-015' });
    const long = setup({ seconds: 1801, chunks: 0 });
    await expect(long.transcriber.run(DATA, CONTEXT)).rejects.toMatchObject({ code: 'AI-003' });
    expect(long.dispose).toHaveBeenCalled();
    const over = setup();
    over.entitlements.assertTranscriptionSeconds.mockRejectedValue(
      new AppException('AUTH-103', 'minutes'),
    );
    await expect(over.transcriber.run(DATA, CONTEXT)).rejects.toMatchObject({ code: 'AUTH-103' });
    expect(over.speech.transcribe).not.toHaveBeenCalled();
  });

  it('should fail for good on audio ffmpeg cannot decode', async () => {
    const { transcriber } = setup();
    jest.mocked(prepareAudio).mockRejectedValueOnce(new UndecodableAudioError());
    await expect(transcriber.run(DATA, CONTEXT)).rejects.toMatchObject({ code: 'VAL-005' });
  });

  it('should record what was paid when a chunk fails, not counted, and mark the note FAILED after the last attempt', async () => {
    const { registry, speech, usage, voiceNote } = setup({ chunks: 6 });
    speech.transcribe.mockImplementation(async (chunk: { flac: Buffer }) => {
      if (chunk.flac.toString() === 'c5') throw new AppException('AI-001', 'down');
      return { text: 'x', languageCode: 'en-US', billedSeconds: 40 };
    });
    await expect(registry.get('transcribe-voice-note')?.(DATA, CONTEXT)).rejects.toMatchObject({
      code: 'AI-001',
    });
    expect(usage.record).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: false, audioSeconds: 200 }),
    );
    expect(voiceNote.updateMany).not.toHaveBeenCalled();
    await registry.onFailed('transcribe-voice-note')?.(DATA, 'AI-001');
    expect(voiceNote.updateMany).toHaveBeenCalledWith({
      where: { id: NOTE, transcriptStatus: 'PENDING', transcriptJobId: JOB },
      data: { transcriptStatus: 'FAILED', transcriptErrorCode: 'AI-001' },
    });
  });

  it('should store an empty transcript for a recording without speech, and pay nothing for no audio', async () => {
    const silent = setup();
    silent.speech.transcribe.mockResolvedValue({ text: '', languageCode: null, billedSeconds: 40 });
    await silent.transcriber.run(DATA, CONTEXT);
    expect(silent.voiceNote.updateMany.mock.calls[0]?.[0].data).toMatchObject({
      transcriptText: '',
      transcriptLanguage: null,
    });
    const empty = setup({ seconds: 0, chunks: 0 });
    await empty.transcriber.run(DATA, CONTEXT);
    expect(empty.usage.record).not.toHaveBeenCalled();
    expect(empty.entitlements.assertTranscriptionSeconds).not.toHaveBeenCalled();
  });
});
