import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

import { ModuleRef } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { VoiceNote, VoiceNoteTranscript } from '@nexlegtiq/shared-contracts';
import type { OfficeId, Role } from '@nexlegtiq/shared-types';
import type { Job, Queue } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';

import { TranscriptionAccess } from './transcription/transcription-access';
import { VoiceNoteTranscriber } from './transcription/voice-note-transcriber';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { getQueue, QUEUE } from '../../common/queue/queues';
import { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { AppConfig } from '../../config/app-config';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import type { PrismaClient } from '../../generated/prisma/client';
import { AiAccess } from '../ai/ai-access';
import { AiCostAlert } from '../ai/ai-cost-alert';
import { AiJobRegistry } from '../ai/ai-job-registry';
import { AiJobs } from '../ai/ai-jobs';
import { AiUsageRecorder } from '../ai/ai-usage';
import { SpeechProviders } from '../ai/speech-providers';
import { AiProcessor } from '../ai/workers/ai.processor';
import { bearerFor } from '../auth/auth.test-helper';
import { EntitlementsService } from '../subscriptions/entitlements.service';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

type Caller = { officeId: string; userId: string; role: Role };
const dataOf = <T>(res: request.Response) => (res.body as { data: T }).data;
const codeOf = (res: request.Response) => (res.body as { error: { code: string } }).error.code;
const run = promisify(execFile);

/** `seconds` of a tone as Opus in WebM, what the office app records (made by ffmpeg, as the worker has it). */
async function recording(seconds: number): Promise<Buffer> {
  const { stdout } = await run(
    'ffmpeg',
    [
      ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi'],
      ...[
        '-i',
        `sine=frequency=330:duration=${seconds}`,
        '-c:a',
        'libopus',
        '-f',
        'webm',
        'pipe:1',
      ],
    ],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout;
}

/** Voice note transcription (MVP-196, D-298) end to end: HTTP, PostgreSQL, Redis, storage, ffmpeg, the fake provider. */
describe('voice note transcription (integration)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  let processor: AiProcessor;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };
  const http = () => request(app.getHttpServer());

  async function office({ optIn = true } = {}) {
    const { id: officeId } = await raw.office.create({
      data: {
        name: `Transcripts ${randomUUID().slice(0, 4)}`,
        settings: { create: { enableTranscription: optIn } },
        subscriptions: liveSubscription(),
      },
    });
    officeIds.push(officeId);
    const user = async (role: Role): Promise<Caller> => {
      const { id } = await raw.user.create({
        data: {
          officeId,
          fullName: `User ${role}`,
          email: `${role.toLowerCase()}-${randomUUID()}@example.test`,
          passwordHash: '!',
          role,
        },
      });
      return { officeId, userId: id, role };
    };
    const lawyer = await user('LAWYER');
    const { id: fileId } = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `T-${randomUUID().slice(0, 8)}`,
        title: 'Lease dispute',
        fileType: 'LITIGATION',
        responsibleLawyerId: lawyer.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    return { officeId, fileId, lawyer, user };
  }

  /** A scanned voice note of `seconds` of audio, stored as an upload would be. */
  async function note(
    o: { officeId: string; fileId: string; lawyer: Caller },
    { seconds = 70, isConfidential = false } = {},
  ): Promise<string> {
    const id = randomUUID();
    const storageKey = `${o.officeId}/${o.fileId}/${id}/${randomUUID()}.webm`;
    const audio = await recording(seconds);
    await app
      .get(TenantRunner)
      .run({ officeId: o.officeId as OfficeId }, () =>
        app.get(StorageService).put(storageKey, audio, { contentType: 'audio/webm' }),
      );
    await raw.voiceNote.create({
      data: {
        id,
        officeId: o.officeId,
        fileId: o.fileId,
        authorId: o.lawyer.userId,
        originalFilename: 'hearing.webm',
        mimeType: 'audio/webm',
        sizeBytes: audio.length,
        checksumSha256: 'a'.repeat(64),
        storageKey,
        status: 'READY',
        isConfidential,
      },
    });
    return id;
  }

  const base = (fileId: string, noteId: string) =>
    `/api/v1/cases/${fileId}/voice-notes/${noteId}/transcript`;
  const transcribe = (who: Caller, fileId: string, noteId: string, language = 'EN') =>
    http().post(base(fileId, noteId)).set(bearerFor(jwt, who)).send({ language });
  const transcriptOf = async (who: Caller, fileId: string, noteId: string) =>
    dataOf<VoiceNoteTranscript>(
      await http().get(base(fileId, noteId)).set(bearerFor(jwt, who)).expect(200),
    );
  /** Runs the queued job the way the worker does. */
  async function work(officeId: string, jobId: string) {
    const job = (await (getQueue(app, QUEUE.AI) as Queue).getJob(`${officeId}_${jobId}`)) as Job;
    await processor.process(job).catch(async (error: Error) => processor.onFailed(job, error));
  }

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      NODE_ENV: 'test',
      SPEECH_PROVIDER: 'fake',
      TRANSCRIPTION_MAX_SECONDS: '600',
      BULLMQ_PREFIX: `test-stt-${randomUUID().slice(0, 8)}`,
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: fixtures across offices.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);
    const registry = app.get(AiJobRegistry, { strict: false });
    const prisma = app.get(PrismaService);
    // The worker provides these; this app is the API, so the test builds them the same way.
    new VoiceNoteTranscriber(
      registry,
      new TranscriptionAccess(app.get(AiAccess, { strict: false }), prisma),
      app.get(SpeechProviders, { strict: false }),
      app.get(EntitlementsService, { strict: false }),
      app.get(StorageService),
      prisma,
      app.get(AiUsageRecorder, { strict: false }),
      await app.resolve(PinoLogger),
    ).onModuleInit();
    processor = new AiProcessor(
      app.get(TenantRunner),
      prisma,
      await app.resolve(PinoLogger),
      registry,
      app.get(AiJobs, { strict: false }),
      app.get(AiCostAlert, { strict: false }),
      app.get(AppConfig),
      app.get(ModuleRef),
    );
  }, 120_000);

  afterAll(async () => {
    if (raw) {
      const where = { officeId: { in: officeIds } };
      await raw.auditLog.deleteMany({ where });
      await raw.aiUsage.deleteMany({ where });
      await raw.aiJob.deleteMany({ where });
      await raw.voiceNote.deleteMany({ where });
      await raw.legalFile.deleteMany({ where });
      await raw.user.deleteMany({ where });
      await raw.officeSettings.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
    }
    await app?.close();
    process.env = savedEnv;
  }, 60_000);

  it('should transcribe a voice note, count its minutes, let its author correct it and find it in search', async () => {
    const o = await office();
    const id = await note(o, { seconds: 70 });
    const listed = dataOf<VoiceNote[]>(
      await http().get(`/api/v1/cases/${o.fileId}/voice-notes`).set(bearerFor(jwt, o.lawyer)),
    );
    expect(listed[0]).toMatchObject({ transcriptStatus: 'NONE', canTranscribe: true });

    const accepted = dataOf<{ jobId: string }>(
      await transcribe(o.lawyer, o.fileId, id).expect(202),
    );
    expect((await transcriptOf(o.lawyer, o.fileId, id)).status).toBe('PENDING');
    // Asked again while it runs: the same job, nothing paid twice.
    expect(
      dataOf<{ jobId: string }>(await transcribe(o.lawyer, o.fileId, id).expect(202)).jobId,
    ).toBe(accepted.jobId);
    await work(o.officeId, accepted.jobId);

    const done = await transcriptOf(o.lawyer, o.fileId, id);
    // Two chunks (55 s + 15 s), each heard by the fake provider in the language asked.
    expect(done).toMatchObject({
      status: 'DONE',
      text: 'fake voice note (55s) fake voice note (15s)',
      language: 'en-US',
      canEdit: true,
    });
    // Billed per chunk, rounded up: the encoder may add a few milliseconds to the 70 seconds.
    expect(done.seconds).toBeGreaterThanOrEqual(70);
    expect(done.seconds).toBeLessThanOrEqual(71);
    const usage = await raw.aiUsage.findMany({ where: { officeId: o.officeId } });
    expect(usage).toEqual([
      expect.objectContaining({
        feature: 'TRANSCRIPTION',
        audioSeconds: done.seconds,
        succeeded: true,
      }),
    ]);
    await transcribe(o.lawyer, o.fileId, id).expect(422);

    const other = await o.user('LAWYER');
    // A teammate on the file who neither recorded the note nor manages: may read it, not edit it.
    await raw.fileTeamMember.create({
      data: { officeId: o.officeId, fileId: o.fileId, userId: other.userId, role: 'MEMBER' },
    });
    await http()
      .patch(base(o.fileId, id))
      .set(bearerFor(jwt, other))
      .send({ text: 'no' })
      .expect(403);
    const edited = dataOf<VoiceNoteTranscript>(
      await http()
        .patch(base(o.fileId, id))
        .set(bearerFor(jwt, o.lawyer))
        .send({ text: 'The orchard lease hearing moved to Sunday.' })
        .expect(200),
    );
    expect(edited).toMatchObject({ editedBy: { id: o.lawyer.userId } });
    const audit = await raw.auditLog.findMany({ where: { entityId: id }, orderBy: { id: 'asc' } });
    expect(audit.map((row) => row.newValues)).toEqual([
      expect.objectContaining({ transcriptStatus: 'PENDING', language: 'EN' }),
      expect.objectContaining({ transcriptEdited: true }),
    ]);
    expect(JSON.stringify(audit)).not.toContain('orchard');

    const found = dataOf<{ voiceNotes: { items: { id: string }[] } }>(
      await http()
        .get('/api/v1/search?q=orchard&type=text')
        .set(bearerFor(jwt, o.lawyer))
        .expect(200),
    );
    expect(found.voiceNotes.items.map((item) => item.id)).toEqual([id]);

    // Another office never reaches it.
    const stranger = await (await office()).user('OFFICE_MANAGER');
    await http().get(base(o.fileId, id)).set(bearerFor(jwt, stranger)).expect(404);
    const theirs = dataOf<{ voiceNotes: { items: unknown[] } }>(
      await http()
        .get('/api/v1/search?q=orchard&type=text')
        .set(bearerFor(jwt, stranger))
        .expect(200),
    );
    expect(theirs.voiceNotes.items).toEqual([]);
  }, 60_000);

  it('should refuse a confidential note, an office that has not opted in, and minutes the plan lacks', async () => {
    const o = await office();
    const secret = await note(o, { seconds: 5, isConfidential: true });
    expect(codeOf(await transcribe(o.lawyer, o.fileId, secret).expect(422))).toBe('BIZ-036');

    const closed = await office({ optIn: false });
    const quiet = await note(closed, { seconds: 5 });
    expect(codeOf(await transcribe(closed.lawyer, closed.fileId, quiet).expect(403))).toBe(
      'AI-005',
    );

    // A plan with 1 minute: the 70-second note is refused by the worker once it measured the audio (FAILED, AUTH-103).
    const small = await office();
    const { id: planId } = await raw.plan.create({
      data: {
        code: `STT_${randomUUID().slice(0, 8)}`,
        name: 'One minute',
        market: 'GLOBAL',
        priceMonthly: '0',
        currency: 'USD',
        storageQuotaMb: 100,
        transcriptionMinutesMonthly: 1,
        features: { transcription: true },
        sortOrder: 999,
      },
    });
    await raw.subscription.updateMany({ where: { officeId: small.officeId }, data: { planId } });
    const long = await note(small, { seconds: 70 });
    const { jobId } = dataOf<{ jobId: string }>(
      await transcribe(small.lawyer, small.fileId, long).expect(202),
    );
    await work(small.officeId, jobId);
    const failed = await transcriptOf(small.lawyer, small.fileId, long);
    expect(failed).toMatchObject({ status: 'FAILED', errorCode: 'AUTH-103', text: null });
    expect(await raw.aiUsage.count({ where: { officeId: small.officeId } })).toBe(0);
    // It can be asked again (in a month, or on a bigger plan).
    const again = dataOf<VoiceNote[]>(
      await http()
        .get(`/api/v1/cases/${small.fileId}/voice-notes`)
        .set(bearerFor(jwt, small.lawyer)),
    );
    expect(again[0]).toMatchObject({ transcriptStatus: 'FAILED', canTranscribe: true });
    await raw.subscription.deleteMany({ where: { planId } });
    await raw.plan.delete({ where: { id: planId } });
  }, 60_000);
});
