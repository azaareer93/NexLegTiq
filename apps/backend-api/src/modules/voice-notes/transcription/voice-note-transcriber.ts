import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { PinoLogger } from 'nestjs-pino';

import { prepareAudio, UndecodableAudioError } from './audio-chunks';
import type { PreparedAudio } from './audio-chunks';
import { TranscriptionAccess } from './transcription-access';
import {
  TRANSCRIBE_VOICE_NOTE_JOB,
  TRANSCRIPTION_FEATURE,
  TranscriptionJobSchema,
} from './transcription-job';
import type { TranscriptionJob } from './transcription-job';
import { BusinessRuleException } from '../../../common/errors/app.exception';
import { StorageService } from '../../../common/storage/storage.service';
import { PrismaService } from '../../../database/prisma.service';
import { AiJobRegistry } from '../../ai/ai-job-registry';
import type { AiJobContext } from '../../ai/ai-job-registry';
import { AiFinalException } from '../../ai/ai-providers';
import { AiUsageRecorder } from '../../ai/ai-usage';
import { mostWords } from '../../ai/providers/google-speech.provider';
import type { SpeechResult } from '../../ai/providers/speech-provider';
import { SpeechProviders } from '../../ai/speech-providers';
import { EntitlementsService } from '../../subscriptions/entitlements.service';

/** Chunks sent at once: a 30-minute note is 33 chunks, about a minute and a half in four lanes. */
const PARALLEL_CHUNKS = 4;

/**
 * The `transcribe-voice-note` job (MVP-196, D-298), run by the `ai` worker in the note's office: the note must still be
 * PENDING for this job (a deleted note, or one asked again, changes nothing); the access is checked again (the office
 * may have switched it off meanwhile); the audio is decoded and cut into chunks, its real length checked against the
 * maximum (AI-003) and the minutes left (AUTH-103), and each chunk sent to the speech provider. The transcript, its
 * language and the billed seconds are stored with DONE, and one AiUsage row records the seconds and their cost — also for
 * a transcription that failed after paying for some chunks (not counted against the minutes, D-144). After the last
 * failed attempt the note is FAILED with the job's code. Audio is never logged, nor the transcript.
 */
@Injectable()
export class VoiceNoteTranscriber implements OnModuleInit {
  constructor(
    private readonly registry: AiJobRegistry,
    private readonly access: TranscriptionAccess,
    private readonly speech: SpeechProviders,
    private readonly entitlements: EntitlementsService,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
    private readonly usage: AiUsageRecorder,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(VoiceNoteTranscriber.name);
  }

  onModuleInit(): void {
    this.registry.register(TRANSCRIBE_VOICE_NOTE_JOB, (data, context) => this.run(data, context), {
      onFailed: (data, code) => this.markFailed(data, code),
    });
  }

  async run(
    data: Record<string, unknown>,
    context: AiJobContext,
  ): Promise<Record<string, unknown>> {
    const job = TranscriptionJobSchema.safeParse(data);
    if (!job.success) throw new AiFinalException('SYS-001', 'Invalid transcription job');
    const storageKey = await this.pending(job.data.voiceNoteId, context.aiJobId);
    if (storageKey === null) return {};
    await this.access.assertEnabled();
    const maxSeconds = this.speech.config?.maxSeconds ?? 0;
    const prepared = await this.prepare(
      job.data.voiceNoteId,
      storageKey,
      maxSeconds,
      context.signal,
    );
    try {
      if (prepared.seconds > maxSeconds) {
        throw new AiFinalException('AI-003', 'The voice note is longer than transcription allows');
      }
      if (prepared.chunkCount > 0) {
        await this.entitlements.assertTranscriptionSeconds(Math.ceil(prepared.seconds));
      }
      const heard = await this.transcribe(job.data, prepared, context);
      return await this.store(job.data.voiceNoteId, context.aiJobId, heard);
    } finally {
      await prepared.dispose();
    }
  }

  /**
   * The note's storage key while it is PENDING for this job, else null (deleted, or asked again). A confidential note is
   * refused as over HTTP (it cannot become confidential later, D-291, but checking costs nothing), one not clean too.
   */
  private async pending(voiceNoteId: string, aiJobId: string): Promise<string | null> {
    const note = await this.prisma.db.voiceNote.findFirst({
      where: { id: voiceNoteId, transcriptStatus: 'PENDING', transcriptJobId: aiJobId },
      select: { storageKey: true, status: true, isConfidential: true },
    });
    if (!note) return null;
    if (note.isConfidential) {
      throw new BusinessRuleException('BIZ-036', 'Confidential voice notes are never transcribed');
    }
    if (note.status !== 'READY') {
      throw new BusinessRuleException('BIZ-015', 'The voice note is not scanned clean');
    }
    return note.storageKey;
  }

  /** The audio decoded and cut into chunks; audio ffmpeg cannot read fails for good (VAL-005, as an unreadable file). */
  private async prepare(
    voiceNoteId: string,
    storageKey: string,
    maxSeconds: number,
    signal: AbortSignal,
  ): Promise<PreparedAudio> {
    const audio = await readAll(await this.storage.getStream(storageKey), signal);
    try {
      return await prepareAudio(audio, { maxSeconds, signal });
    } catch (error) {
      if (!(error instanceof UndecodableAudioError)) throw error;
      this.logger.warn({ voiceNoteId, err: error.cause }, error.message);
      throw new AiFinalException('VAL-005', 'The voice note could not be decoded');
    }
  }

  /** Every chunk, PARALLEL_CHUNKS at a time; the usage is recorded whether or not all of them came back. */
  private async transcribe(
    { language }: TranscriptionJob,
    prepared: PreparedAudio,
    context: AiJobContext,
  ): Promise<Heard> {
    const codes = this.speech.languageCodes(language);
    const results = Array.from<SpeechResult | undefined>({ length: prepared.chunkCount });
    const started = Date.now();
    let next = 0;
    // The first failure stops the lanes from taking more chunks; the ones already sent finish, so their cost is known.
    const failure: { failed: boolean; error?: unknown } = { failed: false };
    const lane = async () => {
      while (!failure.failed && next < prepared.chunkCount) {
        const index = next++;
        try {
          context.signal.throwIfAborted();
          results[index] = await this.speech.transcribe(
            await prepared.chunk(index),
            codes,
            context.signal,
          );
        } catch (error) {
          if (!failure.failed) Object.assign(failure, { failed: true, error });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_CHUNKS, prepared.chunkCount) }, lane));
    const billedSeconds = () => results.reduce((sum, r) => sum + (r?.billedSeconds ?? 0), 0);
    if (failure.failed) {
      if (billedSeconds() > 0) {
        await this.record(context, billedSeconds(), Date.now() - started, false);
      }
      throw failure.error;
    }
    const parts = results.flatMap((r) =>
      r && r.text ? [{ text: r.text, language: r.languageCode }] : [],
    );
    const seconds = billedSeconds();
    if (seconds > 0) await this.record(context, seconds, Date.now() - started, true);
    return {
      text: parts.map((part) => part.text).join(' '),
      language: mostWords(parts) ?? (codes.length === 1 ? (codes[0] ?? null) : null),
      seconds,
    };
  }

  private async record(
    context: AiJobContext,
    audioSeconds: number,
    durationMs: number,
    succeeded: boolean,
  ): Promise<void> {
    const provider = this.speech.provider;
    const price = this.speech.config?.pricePerMinute ?? 0;
    await this.usage.record({
      feature: TRANSCRIPTION_FEATURE,
      provider: provider?.name ?? 'none',
      model: provider?.model ?? 'none',
      inputTokens: 0,
      outputTokens: 0,
      durationMs,
      cached: false,
      succeeded,
      userId: context.userId,
      audioSeconds,
      // Money is never a float (D-017): six places like the column.
      costUsd: new Decimal(price).times(audioSeconds).div(60).toFixed(6),
    });
  }

  /** DONE with the text, only if the note is still PENDING for this job (deleted or asked again → nothing). */
  private async store(
    voiceNoteId: string,
    aiJobId: string,
    heard: Heard,
  ): Promise<Record<string, unknown>> {
    const { count } = await this.prisma.db.voiceNote.updateMany({
      where: { id: voiceNoteId, transcriptStatus: 'PENDING', transcriptJobId: aiJobId },
      data: {
        transcriptStatus: 'DONE',
        transcriptText: heard.text,
        transcriptLanguage: heard.language,
        transcriptSeconds: heard.seconds,
        transcriptErrorCode: null,
        transcribedAt: new Date(),
        transcriptEditedAt: null,
        transcriptEditedById: null,
      },
    });
    return count > 0 ? { voiceNoteId, seconds: heard.seconds } : {};
  }

  /** After the job's last failed attempt (D-298): FAILED with its code, so the note can be transcribed again. */
  async markFailed(data: Record<string, unknown>, errorCode: string): Promise<void> {
    const job = TranscriptionJobSchema.safeParse(data);
    const aiJobId = typeof data['aiJobId'] === 'string' ? data['aiJobId'] : undefined;
    if (!job.success || !aiJobId) return;
    await this.prisma.db.voiceNote.updateMany({
      where: { id: job.data.voiceNoteId, transcriptStatus: 'PENDING', transcriptJobId: aiJobId },
      data: { transcriptStatus: 'FAILED', transcriptErrorCode: errorCode },
    });
  }
}

interface Heard {
  readonly text: string;
  readonly language: string | null;
  readonly seconds: number;
}

async function readAll(stream: NodeJS.ReadableStream, signal: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    signal.throwIfAborted();
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}
