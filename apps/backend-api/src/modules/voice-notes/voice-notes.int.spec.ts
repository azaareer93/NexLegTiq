import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { DownloadLink, VoiceNote } from '@nexlegtiq/shared-contracts';
import type { OfficeId, Role } from '@nexlegtiq/shared-types';
import type { PinoLogger } from 'nestjs-pino';
import request from 'supertest';

import { VoiceNoteScan } from './voice-note-scan';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { AuditService } from '../../common/audit/audit.service';
import { QueueProducer } from '../../common/queue/queue-producer';
import { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { AppConfig } from '../../config/app-config';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { TENANT_MODELS } from '../../database/tenant-models';
import { UnitOfWork } from '../../database/unit-of-work';
import type { PrismaClient } from '../../generated/prisma/client';
import { bearerFor } from '../auth/auth.test-helper';
import { VoiceNoteJobSchema } from '../documents/document-jobs';
import { ClamavScanner } from '../documents/upload/clamav-scanner';
import { StorageUsageService } from '../subscriptions/storage-usage.service';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

type Delegate = { deleteMany(args: unknown): Promise<unknown> };
type Caller = { officeId: string; userId: string; role: Role };
const dataOf = <T>(res: request.Response) => (res.body as { data: T }).data;
const codeOf = (res: request.Response) => (res.body as { error: { code: string } }).error.code;
/** The EICAR anti-virus test string (harmless, but every scanner reports it). */
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const webm = () =>
  Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from('....webm....A_OPUS'),
    Buffer.alloc(2048, 7),
  ]);

/** Voice notes (MVP-195, D-291) on real PostgreSQL, storage and ClamAV. */
describe('voice notes (HTTP + PostgreSQL + storage + ClamAV)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };
  const enqueue = jest.fn().mockResolvedValue(undefined);
  const http = () => request(app.getHttpServer());

  async function office() {
    const { id: officeId } = await raw.office.create({
      data: {
        name: `Voice ${randomUUID().slice(0, 4)}`,
        settings: { create: {} },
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
    const [manager, senior, lawyer, outsider] = [
      await user('OFFICE_MANAGER'),
      await user('SENIOR_LAWYER'),
      await user('LAWYER'),
      await user('LAWYER'),
    ];
    const file = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `V-${randomUUID().slice(0, 8)}`,
        title: 'Lease dispute',
        fileType: 'LITIGATION',
        responsibleLawyerId: lawyer.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    return { officeId, manager, senior, lawyer, outsider, user, fileId: file.id };
  }

  const base = (fileId: string) => `/api/v1/cases/${fileId}/voice-notes`;
  const send = (
    who: Caller,
    fileId: string,
    fields: Record<string, string> = {},
    body: Buffer = webm(),
    filename = 'ملاحظة.webm',
  ) =>
    http()
      .post(base(fileId))
      .set(bearerFor(jwt, who))
      .field(fields)
      .attach('file', body, { filename, contentType: 'application/octet-stream' });
  const list = async (who: Caller, fileId: string) =>
    dataOf<VoiceNote[]>(await http().get(base(fileId)).set(bearerFor(jwt, who)).expect(200));

  const inWorker = <T>(officeId: string, work: (scan: VoiceNoteScan) => Promise<T>) =>
    app
      .get(TenantRunner)
      .run({ officeId: officeId as OfficeId }, () =>
        work(
          new VoiceNoteScan(
            app.get(PrismaService),
            app.get(UnitOfWork),
            app.get(StorageService),
            new ClamavScanner(app.get(AppConfig)),
            app.get(AuditService),
            { setContext: () => undefined, warn: () => undefined } as unknown as PinoLogger,
          ),
        ),
      );
  /** Runs the scan the API last queued, from the very payload it queued. */
  const scanQueued = (officeId: string) => {
    const [queue, name, payload] = enqueue.mock.calls.at(-1) as [string, string, unknown];
    expect([queue, name]).toEqual(['ocr', 'scan-voice-note']);
    return inWorker(officeId, (scan) =>
      scan.run(VoiceNoteJobSchema.parse(payload), new AbortController().signal),
    );
  };

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), { EMAIL_VERIFICATION_ENFORCED: 'false' });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(QueueProducer)
      .useValue({ enqueue, remove: jest.fn() })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: test fixtures across offices.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);
  }, 60_000);

  afterAll(async () => {
    if (raw) {
      const where = { officeId: { in: officeIds } };
      for (const model of [...TENANT_MODELS].filter((name) => name !== 'User').reverse()) {
        const delegate = (raw as unknown as Record<string, Delegate>)[
          model.charAt(0).toLowerCase() + model.slice(1)
        ];
        await delegate?.deleteMany({ where });
      }
      await raw.user.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
    }
    await app?.close();
    process.env = savedEnv;
  });

  it('should store a voice note, play it only once scanned, and delete it with its audio', async () => {
    const o = await office();
    const sent = await send(o.lawyer, o.fileId, { durationSeconds: '42' }).expect(202);
    const note = dataOf<VoiceNote>(sent);
    expect(note).toMatchObject({
      filename: 'ملاحظة.webm',
      mimeType: 'audio/webm',
      durationSeconds: 42,
      status: 'SCANNING',
      isConfidential: false,
      transcriptStatus: 'NONE',
      canDelete: true,
    });
    const row = await raw.voiceNote.findUniqueOrThrow({ where: { id: note.id } });
    expect(row.storageKey.startsWith(`${o.officeId}/${o.fileId}/${note.id}/`)).toBe(true);
    const url = `${base(o.fileId)}/${note.id}`;
    const link = () => http().get(`${url}/download`).set(bearerFor(jwt, o.lawyer));

    expect(codeOf(await link().expect(422))).toBe('BIZ-015');
    await expect(scanQueued(o.officeId)).resolves.toBe('CLEAN');
    const { downloadUrl, expiresIn } = dataOf<DownloadLink>(await link().expect(200));
    expect(expiresIn).toBe(900);
    const audio = await fetch(downloadUrl, { headers: { Range: 'bytes=0-3' } });
    expect(audio.status).toBe(206);
    expect(audio.headers.get('content-type')).toBe('audio/webm');
    expect((await list(o.lawyer, o.fileId))[0]?.status).toBe('READY');

    // It counts in the office's quota.
    await inWorker(o.officeId, async () => {
      await expect(new StorageUsageService(app.get(PrismaService)).usedBytes()).resolves.toBe(
        row.sizeBytes,
      );
    });

    await http().delete(url).set(bearerFor(jwt, o.lawyer)).expect(204);
    expect(await list(o.lawyer, o.fileId)).toEqual([]);
    expect((await fetch(downloadUrl)).status).toBe(404);
    const actions = await raw.auditLog.findMany({
      where: { entityId: note.id },
      orderBy: { id: 'asc' },
    });
    expect(actions.map((a) => a.action).sort()).toEqual(['CREATE', 'DELETE', 'DOWNLOAD']);
    const events = await raw.caseTimelineEvent.findMany({ where: { fileId: o.fileId } });
    expect(events.map((e) => e.eventType).sort()).toEqual([
      'VOICE_NOTE_ADDED',
      'VOICE_NOTE_DELETED',
    ]);
    // A deleted note's late scan changes nothing.
    await expect(scanQueued(o.officeId)).resolves.toBe('SKIPPED');
  });

  it('should quarantine malware, and scan a failed note again without losing its audio', async () => {
    const o = await office();
    // clamd reports EICAR only at the start of a stream, so the stored object is replaced by it.
    const infected = dataOf<VoiceNote>(await send(o.lawyer, o.fileId).expect(202));
    const { storageKey } = await raw.voiceNote.findUniqueOrThrow({ where: { id: infected.id } });
    await inWorker(o.officeId, () =>
      app.get(StorageService).put(storageKey, Buffer.from(EICAR), { contentType: 'audio/webm' }),
    );
    await expect(scanQueued(o.officeId)).resolves.toBe('QUARANTINED');
    const link = (id: string) =>
      http()
        .get(`${base(o.fileId)}/${id}/download`)
        .set(bearerFor(jwt, o.lawyer));
    expect(codeOf(await link(infected.id).expect(422))).toBe('STO-004');
    await expect(
      inWorker(o.officeId, () => app.get(StorageService).head(storageKey)),
    ).resolves.toBeNull();
    expect(await raw.auditLog.count({ where: { entityId: infected.id, action: 'SECURITY' } })).toBe(
      1,
    );

    const note = dataOf<VoiceNote>(await send(o.lawyer, o.fileId).expect(202));
    const retry = () =>
      http()
        .post(`${base(o.fileId)}/${note.id}/retry`)
        .set(bearerFor(jwt, o.lawyer));
    expect(codeOf(await retry().expect(422))).toBe('BIZ-016');
    await inWorker(o.officeId, (scan) => scan.markFailed({ voiceNoteId: note.id }));
    expect(codeOf(await link(note.id).expect(422))).toBe('BIZ-015');
    expect(dataOf<VoiceNote>(await retry().expect(202)).status).toBe('SCANNING');
    await expect(scanQueued(o.officeId)).resolves.toBe('CLEAN');
    await link(note.id).expect(200);
  });

  it('should show confidential voice notes to the manager and the people on the file only', async () => {
    const o = await office();
    const note = dataOf<VoiceNote>(
      await send(o.lawyer, o.fileId, { isConfidential: 'true' }).expect(202),
    );
    await scanQueued(o.officeId);
    expect(note.isConfidential).toBe(true);
    const url = `${base(o.fileId)}/${note.id}`;
    // A senior lawyer sees every file, but not a confidential note of one they are not on.
    expect(await list(o.senior, o.fileId)).toEqual([]);
    await http().get(`${url}/download`).set(bearerFor(jwt, o.senior)).expect(404);
    await http().delete(url).set(bearerFor(jwt, o.senior)).expect(404);
    await send(o.senior, o.fileId, { isConfidential: 'true' }).expect(403);
    expect(await list(o.manager, o.fileId)).toHaveLength(1);
    await http().get(`${url}/download`).set(bearerFor(jwt, o.manager)).expect(200);
    // Once deleted, its audit rows stay with the file, and hidden with it from an admin when the file is confidential.
    await http().delete(url).set(bearerFor(jwt, o.manager)).expect(204);
    const audited = async (who: Caller, path: string) =>
      dataOf<{ items: { action: string }[] }>(
        await http().get(path).set(bearerFor(jwt, who)).expect(200),
      ).items.map((row) => row.action);
    const all = '/api/v1/audit?entityType=VoiceNote';
    expect(await audited(o.manager, `/api/v1/cases/${o.fileId}/audit`)).toEqual(
      expect.arrayContaining(['CREATE', 'DOWNLOAD', 'DELETE']),
    );
    const admin = await o.user('ADMIN');
    expect(await audited(admin, all)).toHaveLength(3);
    await raw.legalFile.update({ where: { id: o.fileId }, data: { isConfidential: true } });
    expect(await audited(admin, all)).toEqual([]);
    // The timeline, which every reader of the file sees, does not point at it.
    const event = await raw.caseTimelineEvent.findFirstOrThrow({
      where: { fileId: o.fileId, eventType: 'VOICE_NOTE_ADDED' },
    });
    expect(event).toMatchObject({ sourceId: null });
    expect(JSON.stringify(event.payload ?? {})).not.toContain(note.id);
  });

  it('should answer 404 to another office and to people without the file, and refuse what is not audio', async () => {
    const o = await office();
    const other = await office();
    const note = dataOf<VoiceNote>(await send(o.lawyer, o.fileId).expect(202));
    const url = `${base(o.fileId)}/${note.id}`;
    await raw.voiceNote.update({ where: { id: note.id }, data: { status: 'FAILED' } });
    for (const who of [other.manager, o.outsider]) {
      expect(codeOf(await http().get(base(o.fileId)).set(bearerFor(jwt, who)).expect(404))).toBe(
        'RES-001',
      );
      await http().get(`${url}/download`).set(bearerFor(jwt, who)).expect(404);
      await http().post(`${url}/retry`).set(bearerFor(jwt, who)).expect(404);
      await http().delete(url).set(bearerFor(jwt, who)).expect(404);
      await send(who, o.fileId).expect(404);
    }
    // Under another file, of the same office or the caller's own, too.
    const second = await raw.legalFile.create({
      data: {
        officeId: o.officeId,
        fileNumber: `V-${randomUUID().slice(0, 8)}`,
        title: 'Another file',
        fileType: 'LITIGATION',
        responsibleLawyerId: o.lawyer.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    const misplaced = `${base(second.id)}/${note.id}`;
    await http().get(`${misplaced}/download`).set(bearerFor(jwt, o.manager)).expect(404);
    await http().post(`${misplaced}/retry`).set(bearerFor(jwt, o.manager)).expect(404);
    await http().delete(misplaced).set(bearerFor(jwt, o.manager)).expect(404);
    await http()
      .delete(`${base(other.fileId)}/${note.id}`)
      .set(bearerFor(jwt, other.manager))
      .expect(404);
    expect(await raw.voiceNote.count({ where: { fileId: o.fileId } })).toBe(1);

    const refused = await send(o.lawyer, o.fileId, {}, Buffer.from('%PDF-1.7 not audio'), 'a.mp3');
    expect([refused.status, codeOf(refused)]).toEqual([415, 'VAL-005']);
    await send(o.lawyer, o.fileId, { durationSeconds: '0' }).expect(400);

    // An archived file takes no more voice notes and keeps those it has (BIZ-007).
    await raw.legalFile.update({ where: { id: o.fileId }, data: { status: 'ARCHIVED' } });
    expect(codeOf(await send(o.lawyer, o.fileId).expect(422))).toBe('BIZ-007');
    expect(codeOf(await http().delete(url).set(bearerFor(jwt, o.manager)).expect(422))).toBe(
      'BIZ-007',
    );
  });
});
