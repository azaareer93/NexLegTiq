import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type {
  FileEmailAddress,
  InboundEmailReceipt,
  IngestedEmail,
  IngestedEmailDetail,
} from '@nexlegtiq/shared-contracts';
import type { OfficeId, Role } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';
import request from 'supertest';

import { EmailImporter } from './email-import';
import { EmailIntake } from './email-intake';
import { IngestEmailJobSchema } from './email-jobs';
import { EmailRetention } from './email-retention';
import { mailgunPost, SAMPLE_PDF } from './inbound-email.test-helper';
import type { SampleMessage } from './inbound-email.test-helper';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { AuditService } from '../../common/audit/audit.service';
import { QueueProducer } from '../../common/queue/queue-producer';
import { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import { integrationEnv } from '../../config/env.fixture';
import { PrismaService } from '../../database/prisma.service';
import { TENANT_MODELS } from '../../database/tenant-models';
import { UnitOfWork } from '../../database/unit-of-work';
import type { PrismaClient } from '../../generated/prisma/client';
import { bearerFor } from '../auth/auth.test-helper';
import { liveSubscription } from '../subscriptions/subscription.test-helper';

type Delegate = { deleteMany(args: unknown): Promise<unknown> };
type Caller = { officeId: string; userId: string; role: Role; email: string };
const dataOf = <T>(res: request.Response) => (res.body as { data: T }).data;
const codeOf = (res: request.Response) => (res.body as { error: { code: string } }).error.code;
const KEY = 'ci-only-mailgun-integration-key';
const DOMAIN = 'in.nexlegtiq.test';
const logger = {
  setContext: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  error: () => undefined,
} as unknown as PinoLogger;

/** Email intake (MVP-198, D-300) on real PostgreSQL, Redis and storage, with Mailgun-signed sample messages. */
describe('email intake (HTTP + PostgreSQL + storage)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  const officeIds: string[] = [];
  const savedEnv = { ...process.env };
  const enqueue = jest.fn().mockResolvedValue(undefined);
  const http = () => request(app.getHttpServer());
  const webhook = () => http().post('/api/v1/inbound-email/mailgun');

  async function office() {
    const { id: officeId } = await raw.office.create({
      data: {
        name: `Mail ${randomUUID().slice(0, 4)}`,
        settings: { create: {} },
        subscriptions: liveSubscription(),
      },
    });
    officeIds.push(officeId);
    const user = async (role: Role, isActive = true): Promise<Caller> => {
      const email = `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@office.example`;
      const { id } = await raw.user.create({
        data: { officeId, fullName: `User ${role}`, email, passwordHash: '!', role, isActive },
      });
      return { officeId, userId: id, role, email };
    };
    const manager = await user('OFFICE_MANAGER');
    const lawyer = await user('LAWYER');
    const file = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `M-${randomUUID().slice(0, 8)}`,
        title: 'Lease dispute',
        fileType: 'LITIGATION',
        responsibleLawyerId: lawyer.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    // Made with the file (its system folders).
    const folder = await raw.documentFolder.findFirstOrThrow({
      where: { fileId: file.id, systemKey: 'CORRESPONDENCE' },
    });
    return { officeId, manager, lawyer, user, fileId: file.id, folderId: folder.id };
  }
  type Office = Awaited<ReturnType<typeof office>>;

  const addressOf = async (who: Caller, fileId: string) =>
    dataOf<FileEmailAddress>(
      await http()
        .get(`/api/v1/cases/${fileId}/email-address`)
        .set(bearerFor(jwt, who))
        .expect(200),
    );

  const post = (message: SampleMessage) => mailgunPost(webhook(), KEY, message);

  /** Runs the intake job the webhook last queued, from the very payload it queued, in its office. */
  async function intakeQueued(officeId: string) {
    const [queue, name, payload] = enqueue.mock.calls.at(-1) as [string, string, unknown];
    expect([queue, name]).toEqual(['batch-ingest', 'ingest-email']);
    return app
      .get(TenantRunner)
      .run({ officeId: officeId as OfficeId }, () =>
        new EmailIntake(
          app.get(ClsService),
          app.get(UnitOfWork),
          app.get(EmailImporter),
          app.get(AuditService),
          logger,
        ).run(IngestEmailJobSchema.parse(payload)),
      );
  }

  /** A message to the file from `from`, recorded by the webhook and judged by the intake job. */
  async function deliver(o: Office, message: Omit<SampleMessage, 'to'>) {
    const { address } = await addressOf(o.lawyer, o.fileId);
    const receipt = dataOf<InboundEmailReceipt>(
      await post({ to: address ?? '', ...message }).req.expect(202),
    );
    expect(receipt).toEqual({ accepted: 1 });
    return intakeQueued(o.officeId);
  }

  const correspondence = async (who: Caller, fileId: string) =>
    dataOf<IngestedEmail[]>(
      await http().get(`/api/v1/cases/${fileId}/emails`).set(bearerFor(jwt, who)).expect(200),
    );
  const quarantine = async (who: Caller) =>
    dataOf<IngestedEmail[]>(
      await http().get('/api/v1/ingested-emails/quarantine').set(bearerFor(jwt, who)).expect(200),
    );

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      INBOUND_EMAIL_ENABLED: 'true',
      INBOUND_EMAIL_DOMAIN: DOMAIN,
      MAILGUN_WEBHOOK_SIGNING_KEY: KEY,
    });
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

  it('should give a file one stable address, which only the OM may replace', async () => {
    const o = await office();
    const first = await addressOf(o.lawyer, o.fileId);
    expect(first).toMatchObject({ enabled: true, rotatedAt: null, canRotate: false });
    expect(first.address).toMatch(new RegExp(`^f-[a-z2-7]{26}@${DOMAIN.replace(/\./g, '\\.')}$`));
    expect(await addressOf(o.manager, o.fileId)).toMatchObject({
      address: first.address,
      canRotate: true,
    });

    const rotate = (who: Caller) =>
      http().post(`/api/v1/cases/${o.fileId}/email-address/rotate`).set(bearerFor(jwt, who));
    expect(codeOf(await rotate(o.lawyer).expect(403))).toBe('AUTH-100');
    const rotated = dataOf<FileEmailAddress>(await rotate(o.manager).expect(201));
    expect(rotated.address).not.toBe(first.address);
    expect(rotated.rotatedAt).not.toBeNull();

    // Mail to the old address is refused without a retry (406); the audit never holds the token.
    const old = await post({ to: first.address ?? '', from: o.lawyer.email }).req.expect(406);
    expect(codeOf(old)).toBe('EXT-003');
    const audit = await raw.auditLog.findFirstOrThrow({
      where: { officeId: o.officeId, entityType: 'FileEmailAddress' },
    });
    expect(JSON.stringify(audit.newValues)).not.toContain(rotated.address?.slice(2, 28) ?? '-');
  });

  it("should take an office user's signed mail into the file, attachments as scanned documents", async () => {
    const o = await office();
    enqueue.mockClear();
    const outcome = await deliver(o, {
      from: o.lawyer.email,
      subject: 'Court ruling attached',
      body: 'Please file the attached ruling.\r\nThanks',
      attachments: [
        { filename: 'حكم المحكمة.pdf', content: SAMPLE_PDF },
        { filename: 'tool.exe', content: Buffer.from('MZ\x90\x00not allowed') },
      ],
    });
    expect(outcome).toBe('ACCEPTED');

    const [email] = await correspondence(o.lawyer, o.fileId);
    expect(email).toMatchObject({
      status: 'ACCEPTED',
      fromAddress: o.lawyer.email,
      subject: 'Court ruling attached',
      bodyRemoved: false,
      sender: { id: o.lawyer.userId },
      file: null,
    });
    const [pdf, exe] = email?.attachments ?? [];
    expect(pdf).toMatchObject({
      filename: 'حكم المحكمة.pdf',
      status: 'IMPORTED',
      skipReason: null,
    });
    expect(exe).toMatchObject({
      filename: 'tool.exe',
      status: 'SKIPPED',
      skipReason: 'VAL-005',
      documentId: null,
    });

    const document = await raw.document.findUniqueOrThrow({ where: { id: pdf?.documentId ?? '' } });
    expect(document).toMatchObject({
      fileId: o.fileId,
      folderId: o.folderId,
      documentType: 'CORRESPONDENCE',
      status: 'SCANNING',
      uploadedById: o.lawyer.userId,
      mimeType: 'application/pdf',
    });
    expect(document.storageKey.startsWith(`${o.officeId}/${o.fileId}/`)).toBe(true);
    const [queue, name, job] = enqueue.mock.calls.at(-1) as [string, string, unknown];
    expect([queue, name, job]).toEqual([
      'ocr',
      'scan-document',
      { documentId: document.id, versionNumber: 1 },
    ]);
    // The staged object is the document's first version.
    const stored = await app
      .get(TenantRunner)
      .run({ officeId: o.officeId as OfficeId }, async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of await app.get(StorageService).getStream(document.storageKey)) {
          chunks.push(chunk as Buffer);
        }
        return Buffer.concat(chunks);
      });
    expect(stored.equals(SAMPLE_PDF)).toBe(true);

    const detail = dataOf<IngestedEmailDetail>(
      await http()
        .get(`/api/v1/cases/${o.fileId}/emails/${email?.id}`)
        .set(bearerFor(jwt, o.lawyer))
        .expect(200),
    );
    expect(detail).toMatchObject({
      bodyText: 'Please file the attached ruling.\nThanks',
      senderVerified: true,
    });
    const event = await raw.caseTimelineEvent.findFirstOrThrow({
      where: { fileId: o.fileId, eventType: 'EMAIL_RECEIVED' },
    });
    expect(event).toMatchObject({ actorId: o.lawyer.userId, sourceId: email?.id });
  });

  it('should refuse bad, stale and replayed signatures, and keep one copy of a message', async () => {
    const o = await office();
    const { address } = await addressOf(o.lawyer, o.fileId);
    const to = address ?? '';
    const before = await raw.ingestedEmail.count({ where: { officeId: o.officeId } });

    expect(
      codeOf(
        await mailgunPost(webhook(), 'not-the-signing-key-000', {
          to,
          from: o.lawyer.email,
        }).req.expect(401),
      ),
    ).toBe('AUTH-003');
    expect(
      codeOf(await post({ to, from: o.lawyer.email, signedAgo: 13 * 3600 }).req.expect(401)),
    ).toBe('AUTH-003');
    const unsigned = await webhook()
      .field('recipient', to)
      .field('from', o.lawyer.email)
      .expect(401);
    expect(codeOf(unsigned)).toBe('AUTH-003');
    expect(await raw.ingestedEmail.count({ where: { officeId: o.officeId } })).toBe(before);

    const token = randomUUID().replace(/-/g, '');
    await post({ to, from: o.lawyer.email, messageId: 'dup-1', token }).req.expect(202);
    // The very same signed post again: refused as a replay.
    expect(
      codeOf(await post({ to, from: o.lawyer.email, messageId: 'dup-1', token }).req.expect(401)),
    ).toBe('AUTH-003');
    // The same message re-sent with a new signature: recognised by its Message-Id.
    const again = await post({ to, from: o.lawyer.email, messageId: 'dup-1' }).req.expect(202);
    expect(dataOf<InboundEmailReceipt>(again)).toEqual({ accepted: 0 });
    expect(await raw.ingestedEmail.count({ where: { officeId: o.officeId } })).toBe(before + 1);

    expect(
      codeOf(
        await post({ to: `f-${'a'.repeat(26)}@${DOMAIN}`, from: o.lawyer.email }).req.expect(406),
      ),
    ).toBe('EXT-003');
    expect(
      codeOf(await post({ to: 'someone@elsewhere.example', from: o.lawyer.email }).req.expect(406)),
    ).toBe('EXT-003');
  });

  it('should quarantine strangers for the OM, who accepts them into the file', async () => {
    const o = await office();
    const outcome = await deliver(o, {
      from: 'opposing.counsel@law.example',
      subject: 'Settlement offer',
      attachments: [{ filename: 'offer.pdf', content: SAMPLE_PDF }],
    });
    expect(outcome).toBe('QUARANTINED');
    expect(await correspondence(o.lawyer, o.fileId)).toEqual([]);
    expect(
      codeOf(
        await http()
          .get('/api/v1/ingested-emails/quarantine')
          .set(bearerFor(jwt, o.lawyer))
          .expect(403),
      ),
    ).toBe('AUTH-100');

    const [held] = await quarantine(o.manager);
    expect(held).toMatchObject({
      status: 'QUARANTINED',
      quarantineReason: 'UNKNOWN_SENDER',
      fromAddress: 'opposing.counsel@law.example',
      file: { id: o.fileId, title: 'Lease dispute' },
      attachments: [{ filename: 'offer.pdf', status: 'STORED', documentId: null }],
    });
    // Nothing of it is a document yet.
    expect(await raw.document.count({ where: { fileId: o.fileId } })).toBe(0);

    const url = `/api/v1/ingested-emails/quarantine/${held?.id}`;
    const detail = dataOf<IngestedEmailDetail>(
      await http().get(url).set(bearerFor(jwt, o.manager)).expect(200),
    );
    expect(detail.bodyText).toContain('The hearing moved to Monday.');
    const accepted = dataOf<IngestedEmailDetail>(
      await http().post(`${url}/accept`).set(bearerFor(jwt, o.manager)).expect(200),
    );
    expect(accepted).toMatchObject({ status: 'ACCEPTED', quarantineReason: null });
    const documentId = accepted.attachments[0]?.documentId ?? '';
    await expect(
      raw.document.findUniqueOrThrow({ where: { id: documentId } }),
    ).resolves.toMatchObject({
      uploadedById: o.manager.userId,
      status: 'SCANNING',
    });
    expect(await correspondence(o.lawyer, o.fileId)).toHaveLength(1);
    expect(
      codeOf(await http().post(`${url}/accept`).set(bearerFor(jwt, o.manager)).expect(422)),
    ).toBe('BIZ-037');
  });

  it("should hold an office user's address without a vouched domain, spam and archived files", async () => {
    const o = await office();
    await expect(deliver(o, { from: o.lawyer.email, dkim: false })).resolves.toBe('QUARANTINED');
    await expect(deliver(o, { from: o.lawyer.email, spam: true })).resolves.toBe('QUARANTINED');
    const inactive = await o.user('LAWYER', false);
    await expect(deliver(o, { from: inactive.email })).resolves.toBe('QUARANTINED');
    const reasons = (await quarantine(o.manager)).map((email) => email.quarantineReason).sort();
    expect(reasons).toEqual(['SPAM', 'UNKNOWN_SENDER', 'UNVERIFIED_SENDER']);

    await raw.legalFile.update({ where: { id: o.fileId }, data: { status: 'ARCHIVED' } });
    await expect(deliver(o, { from: o.lawyer.email })).resolves.toBe('QUARANTINED');
    const archived = (await quarantine(o.manager)).find(
      (email) => email.quarantineReason === 'FILE_ARCHIVED',
    );
    const res = await http()
      .post(`/api/v1/ingested-emails/quarantine/${archived?.id}/accept`)
      .set(bearerFor(jwt, o.manager))
      .expect(422);
    expect(codeOf(res)).toBe('BIZ-007');
  });

  it('should drop a held email with its body and staged attachments', async () => {
    const o = await office();
    await deliver(o, {
      from: 'stranger@spam.example',
      attachments: [{ filename: 'invoice.pdf', content: SAMPLE_PDF }],
    });
    const [held] = await quarantine(o.manager);
    const staged = await raw.ingestedEmailAttachment.findFirstOrThrow({
      where: { emailId: held?.id ?? '' },
    });
    await http()
      .post(`/api/v1/ingested-emails/quarantine/${held?.id}/drop`)
      .set(bearerFor(jwt, o.manager))
      .expect(204);
    await expect(
      raw.ingestedEmail.findUniqueOrThrow({ where: { id: held?.id ?? '' } }),
    ).resolves.toMatchObject({
      status: 'DROPPED',
      bodyText: null,
      fromAddress: 'stranger@spam.example',
      reviewedById: o.manager.userId,
    });
    await expect(
      raw.ingestedEmailAttachment.findUniqueOrThrow({ where: { id: staged.id } }),
    ).resolves.toMatchObject({ status: 'DISCARDED', storageKey: null });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const gone = await app.get(TenantRunner).run({ officeId: o.officeId as OfficeId }, () =>
      app
        .get(StorageService)
        .getStream(staged.storageKey ?? '')
        .then(
          () => false,
          () => true,
        ),
    );
    expect(gone).toBe(true);
    expect(await quarantine(o.manager)).toEqual([]);
  });

  it("should keep every office's mail and quarantine to itself", async () => {
    const a = await office();
    const b = await office();
    await deliver(a, { from: a.lawyer.email });
    await deliver(a, { from: 'stranger@elsewhere.example' });
    const [held] = await quarantine(a.manager);
    const [email] = await correspondence(a.lawyer, a.fileId);

    const asB = (path: string) => http().get(path).set(bearerFor(jwt, b.manager));
    await asB(`/api/v1/cases/${a.fileId}/emails`).expect(404);
    await asB(`/api/v1/cases/${a.fileId}/emails/${email?.id}`).expect(404);
    await asB(`/api/v1/cases/${a.fileId}/email-address`).expect(404);
    await asB(`/api/v1/ingested-emails/quarantine/${held?.id}`).expect(404);
    expect(await quarantine(b.manager)).toEqual([]);
    await http()
      .post(`/api/v1/ingested-emails/quarantine/${held?.id}/accept`)
      .set(bearerFor(jwt, b.manager))
      .expect(404);
    // B's mail with A's file address goes to A's file, never B's: the token alone names the office.
    expect(await raw.ingestedEmail.count({ where: { officeId: b.officeId } })).toBe(0);
  });

  it('should remove bodies after 90 days and drop quarantine nobody reviewed', async () => {
    const o = await office();
    await deliver(o, { from: o.lawyer.email });
    await deliver(o, {
      from: 'stranger@elsewhere.example',
      attachments: [{ filename: 'a.pdf', content: SAMPLE_PDF }],
    });
    const old = new Date(Date.now() - 91 * 86_400_000);
    await raw.ingestedEmail.updateMany({
      where: { officeId: o.officeId },
      data: { receivedAt: old },
    });
    // A received email whose job was lost: queued again.
    const lost = await raw.ingestedEmail.create({
      data: {
        officeId: o.officeId,
        fileId: o.fileId,
        messageId: 'lost@x',
        fromAddress: o.lawyer.email,
        subject: 'lost',
        bodyText: 'x',
        receivedAt: new Date(Date.now() - 2 * 3600_000),
      },
    });
    enqueue.mockClear();

    const retention = new EmailRetention(
      app.get(PrismaService),
      app.get(TenantRunner),
      app.get(UnitOfWork),
      app.get(StorageService),
      app.get(QueueProducer),
      app.get(AuditService),
      logger,
    );
    const result = await retention.run();
    expect(result.bodiesRemoved).toBeGreaterThanOrEqual(1);
    expect(result.dropped).toBeGreaterThanOrEqual(1);
    expect(enqueue).toHaveBeenCalledWith(
      'batch-ingest',
      'ingest-email',
      { emailId: lost.id },
      expect.objectContaining({ jobId: expect.stringContaining(lost.id) }),
    );

    const [email] = await correspondence(o.lawyer, o.fileId);
    expect(email?.bodyRemoved).toBe(true);
    const detail = dataOf<IngestedEmailDetail>(
      await http()
        .get(`/api/v1/cases/${o.fileId}/emails/${email?.id}`)
        .set(bearerFor(jwt, o.lawyer))
        .expect(200),
    );
    expect(detail.bodyText).toBeNull();
    expect(await quarantine(o.manager)).toEqual([]);
    const attachments = await raw.ingestedEmailAttachment.findMany({
      where: { officeId: o.officeId },
    });
    expect(attachments.map((attachment) => attachment.status)).toEqual(['DISCARDED']);
  });
});
