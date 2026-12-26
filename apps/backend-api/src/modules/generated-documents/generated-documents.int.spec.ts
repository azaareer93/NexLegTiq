import { randomUUID } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { OfficeId, Role } from '@nexlegtiq/shared-types';
import mammoth from 'mammoth';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import { extractText, getDocumentProxy } from 'unpdf';

import { GeneratedDocumentBuilder } from './generated-document.builder';
import { MergeValues } from './merge-values';
import { AppModule } from '../../app/app.module';
import { configureApp } from '../../app/configure-app';
import { AuditService } from '../../common/audit/audit.service';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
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
import { UploadIntake } from '../documents/upload/upload-intake';
import { canPrint, TEST_CHROMIUM } from '../invoices/pdf/chromium.test-helper';
import { liveSubscription } from '../subscriptions/subscription.test-helper';
import { TimelineService } from '../timeline/timeline.service';

interface SeededUser {
  readonly userId: string;
  readonly officeId: OfficeId;
  readonly role: Role;
}
type Delegate = { deleteMany(args: unknown): Promise<unknown> };

const BODY =
  '<h1 style="text-align:center">إشعار عدلي</h1>' +
  '<p>إلى السيد {{client.fullName}}، رقم الهوية {{client.nationalId}}.</p>' +
  '<p>المدعي: {{parties[PLAINTIFF].name}} — الملف {{file.fileNumber}}</p>' +
  '<p>{{parties[DEFENDANT].name}}</p>';

/** MVP-189 (D-283) on real PostgreSQL, Redis and storage: preview, generation into a file, isolation. */
describe('generated documents (HTTP + PostgreSQL)', () => {
  let app: NestExpressApplication;
  let raw: PrismaClient;
  let jwt: JwtService;
  let builder: GeneratedDocumentBuilder;
  const savedEnv = { ...process.env };
  const officeIds: string[] = [];
  const storedKeys: { officeId: OfficeId; key: string }[] = [];
  let manager: SeededUser;
  let trainee: SeededUser;
  let admin: SeededUser;
  let other: SeededUser;
  let fileId = '';
  let templateId = '';
  let otherTemplateId = '';

  const http = () => request(app.getHttpServer());
  const as = (user: SeededUser) => bearerFor(jwt, user);
  const base = () => `/api/v1/cases/${fileId}/generated-documents`;

  async function seedOffice(name: string): Promise<OfficeId> {
    const office = await raw.office.create({
      data: { name, settings: { create: {} }, subscriptions: liveSubscription() },
    });
    officeIds.push(office.id);
    return office.id as OfficeId;
  }

  async function seedUser(
    officeId: OfficeId,
    role: Role,
    fullName: string = role,
  ): Promise<SeededUser> {
    const user = await raw.user.create({
      data: {
        officeId,
        fullName,
        email: `generated-${randomUUID()}@example.test`,
        passwordHash: '!',
        role,
      },
    });
    return { userId: user.id, officeId, role };
  }

  const templateIn = async (officeId: string, language = 'AR') =>
    (
      await raw.documentTemplate.create({
        data: {
          officeId,
          nameAr: 'إشعار عدلي',
          nameEn: 'Legal notice',
          category: 'LEGAL_NOTICE',
          language: language as 'AR',
          body: BODY,
        },
      })
    ).id;

  /** Payloads of the queued jobs, by generated document: the worker runs exactly what was queued. */
  const queued = new Map<string, { generatedDocumentId: string; overrides?: string }>();
  /** What the worker does with the queued job, in the file's office. */
  const runJob = (officeId: OfficeId, id: string) =>
    app
      .get(TenantRunner)
      .run({ officeId }, () =>
        builder.run(
          queued.get(id) ?? { generatedDocumentId: id },
          new AbortController().signal,
          true,
        ),
      );

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv(), {
      EMAIL_VERIFICATION_ENFORCED: 'false',
      ...(TEST_CHROMIUM ? { PDF_CHROMIUM_PATH: TEST_CHROMIUM } : {}),
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    // unscoped: fixtures for two offices and checks across them.
    raw = app.get(PrismaService).unscoped();
    jwt = app.get(JwtService);
    const producer = app.get(QueueProducer, { strict: false });
    const enqueue = producer.enqueue.bind(producer);
    jest.spyOn(producer, 'enqueue').mockImplementation(async (queue, name, data, opts) => {
      if (name === 'generate-document') {
        const job = data as { generatedDocumentId: string; overrides?: string };
        queued.set(job.generatedDocumentId, job);
      }
      return enqueue(queue, name, data, opts);
    });
    // The worker provides the builder; this app is the API, so the test builds it the same way.
    const get = <T>(type: new (...args: never[]) => T) => app.get(type, { strict: false });
    builder = new GeneratedDocumentBuilder(
      get(PrismaService),
      get(UnitOfWork),
      get(ClsService),
      get(StorageService),
      get(UploadIntake),
      get(MergeValues),
      get(FieldCipher),
      get(TimelineService),
      get(AuditService),
      get(QueueProducer),
      get(AppConfig),
      await app.resolve(PinoLogger),
    );

    const officeId = await seedOffice('Generation office');
    manager = await seedUser(officeId, 'OFFICE_MANAGER', 'Layla Manager');
    trainee = await seedUser(officeId, 'TRAINEE');
    admin = await seedUser(officeId, 'ADMIN');
    const otherOffice = await seedOffice('Other generation office');
    other = await seedUser(otherOffice, 'OFFICE_MANAGER');
    const file = await raw.legalFile.create({
      data: {
        officeId,
        fileNumber: `GEN-${randomUUID().slice(0, 8)}`,
        title: 'Lease dispute',
        fileType: 'LITIGATION',
        responsibleLawyerId: manager.userId,
        jurisdiction: 'PALESTINE',
        currency: 'ILS',
      },
    });
    fileId = file.id;
    await raw.fileTeamMember.create({
      data: { officeId, fileId, userId: trainee.userId, role: 'MEMBER' },
    });
    const clientId = randomUUID();
    const cipher = app.get(FieldCipher);
    await raw.client.create({
      data: {
        id: clientId,
        officeId,
        clientType: 'INDIVIDUAL',
        displayName: 'Omar',
        fullName: 'Omar <b>Haddad</b>',
        nationalId: cipher.encrypt(
          '401234567',
          CipherContexts.client('nationalId', officeId, clientId),
        ),
      },
    });
    await raw.fileClient.create({ data: { officeId, fileId, clientId, isPrimary: true } });
    const party = await raw.party.create({
      data: { officeId, isIndividual: false, companyName: 'شركة النور Al-Noor Ltd' },
    });
    await raw.fileParty.create({
      data: { officeId, fileId, partyId: party.id, partyType: 'PLAINTIFF' },
    });
    templateId = await templateIn(officeId);
    otherTemplateId = await templateIn(otherOffice);
  }, 60_000);

  afterAll(async () => {
    if (raw) {
      for (const { officeId, key } of storedKeys) {
        await app
          .get(TenantRunner)
          .run({ officeId }, () => app.get(StorageService).delete(key))
          .catch(() => undefined);
      }
      const where = { officeId: { in: officeIds } };
      for (const model of [...TENANT_MODELS].filter((name) => name !== 'User').reverse()) {
        const name = model.charAt(0).toLowerCase() + model.slice(1);
        await (raw as unknown as Record<string, Delegate>)[name]?.deleteMany({ where });
      }
      await raw.documentTemplate.deleteMany({ where });
      await raw.user.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: { in: officeIds } } });
    }
    await app?.close();
    process.env = savedEnv;
  }, 60_000);

  it('should preview the filled template, escaping values and listing missing fields first', async () => {
    const res = await http()
      .post(`${base()}/preview`)
      .set(as(manager))
      .send({ templateId })
      .expect(200);
    expect(res.body.data.html).toContain('<bdi>Omar &lt;b&gt;Haddad&lt;/b&gt;</bdi>');
    expect(res.body.data.html).toContain('<bdi>401234567</bdi>');
    expect(res.body.data.missingFields).toEqual(['parties[DEFENDANT].name']);
    // A trainee may add documents but not see client records: the identity number is missing for them.
    const trainees = await http()
      .post(`${base()}/preview`)
      .set(as(trainee))
      .send({ templateId, overrides: { 'parties[DEFENDANT].name': 'Typed defendant' } })
      .expect(200);
    expect(trainees.body.data.missingFields).toEqual(['client.nationalId']);
    expect(trainees.body.data.html).not.toContain('401234567');
    expect(trainees.body.data.html).toContain('<bdi>Typed defendant</bdi>');
  });

  it('should refuse unknown fields, callers without the upload right and other offices (404)', async () => {
    const bad = await http()
      .post(`${base()}/preview`)
      .set(as(manager))
      .send({ templateId, overrides: { 'client.password': 'x' } })
      .expect(400);
    expect(bad.body.error.code).toBe('VAL-001');
    await http().post(`${base()}/preview`).set(as(admin)).send({ templateId }).expect(403);
    for (const path of ['/preview', '']) {
      await http()
        .post(`${base()}${path}`)
        .set(as(other))
        .send({ templateId: otherTemplateId, format: 'PDF' })
        .expect(404);
      await http()
        .post(`${base()}${path}`)
        .set(as(manager))
        .send({ templateId: otherTemplateId, format: 'PDF' })
        .expect(404);
    }
    await http()
      .post('/api/v1/cases/not-a-uuid/generated-documents/preview')
      .set(as(manager))
      .send({ templateId })
      .expect(404);
  });

  it('should generate a DOCX into the file as version 1, with its text, timeline and audit', async () => {
    const accepted = await http()
      .post(base())
      .set(as(manager))
      .send({
        templateId,
        format: 'DOCX',
        overrides: { 'parties[DEFENDANT].name': 'Defendant Co' },
      })
      .expect(202);
    const id = accepted.body.data.id as string;
    expect(accepted.body.data).toMatchObject({
      status: 'QUEUED',
      format: 'DOCX',
      missingFields: [],
    });
    // The overrides travel encrypted: nothing of them is in the job row or the audit.
    const audit = await raw.auditLog.findFirst({
      where: { entityType: 'GeneratedDocument', entityId: id },
    });
    expect(JSON.stringify(audit?.newValues)).not.toContain('Defendant Co');

    const result = await runJob(manager.officeId, id);
    const documentId = result['documentId'] as string;
    const done = await http().get(`${base()}/${id}`).set(as(trainee)).expect(200);
    expect(done.body.data).toMatchObject({ status: 'READY', documentId });
    await http().get(`${base()}/${id}`).set(as(other)).expect(404);

    const version = await raw.documentVersion.findFirstOrThrow({ where: { documentId } });
    storedKeys.push({ officeId: manager.officeId, key: version.storageKey });
    expect(version.storageKey.startsWith(`${manager.officeId}/${fileId}/${documentId}/`)).toBe(
      true,
    );
    const document = await raw.document.findFirstOrThrow({ where: { id: documentId } });
    expect(document).toMatchObject({
      status: 'SCANNING',
      documentType: 'LEGAL_NOTICE',
      currentVersion: 1,
    });
    const text = await raw.documentText.findFirstOrThrow({ where: { documentId } });
    expect(text.text).toContain('إلى السيد Omar <b>Haddad</b>');
    expect(text.ocrEngine).toBe('template');
    expect(
      await raw.caseTimelineEvent.count({
        where: { fileId, eventType: 'DOCUMENT_UPLOADED', sourceId: documentId },
      }),
    ).toBe(1);
    expect(
      await raw.auditLog.count({
        where: { entityType: 'Document', entityId: documentId, userId: manager.userId },
      }),
    ).toBe(1);

    const stream = await app
      .get(TenantRunner)
      .run({ officeId: manager.officeId }, () =>
        app.get(StorageService).getStream(version.storageKey),
      );
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
    const { value } = await mammoth.extractRawText({ buffer: Buffer.concat(chunks) });
    expect(value).toContain('شركة النور Al-Noor Ltd');
    expect(value).toContain('Defendant Co');
    // A second run of the same job changes nothing.
    await expect(runJob(manager.officeId, id)).resolves.toEqual({ skipped: 'NOT_QUEUED' });
  });

  (canPrint ? it : it.skip)(
    'should print a PDF with Amiri whose text reads back',
    async () => {
      const accepted = await http()
        .post(base())
        .set(as(manager))
        .send({ templateId, format: 'PDF' })
        .expect(202);
      const id = accepted.body.data.id as string;
      const { documentId } = (await runJob(manager.officeId, id)) as { documentId: string };
      const version = await raw.documentVersion.findFirstOrThrow({ where: { documentId } });
      storedKeys.push({ officeId: manager.officeId, key: version.storageKey });
      expect(version.mimeType).toBe('application/pdf');
      const stream = await app
        .get(TenantRunner)
        .run({ officeId: manager.officeId }, () =>
          app.get(StorageService).getStream(version.storageKey),
        );
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
      const pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)));
      const { text } = await extractText(pdf, { mergePages: true });
      const normal = text.normalize('NFKC');
      expect(normal).toContain('Al-Noor Ltd');
      expect(normal).toContain('401234567');
      // Arabic comes back from a PDF in visual order: either way round, the words are there.
      expect(normal.includes('عدلي') || normal.includes([...'عدلي'].reverse().join(''))).toBe(true);
    },
    60_000,
  );

  it('should mark the job FAILED when its file was archived meanwhile', async () => {
    const accepted = await http()
      .post(base())
      .set(as(manager))
      .send({ templateId, format: 'DOCX' })
      .expect(202);
    const id = accepted.body.data.id as string;
    await raw.legalFile.update({ where: { id: fileId }, data: { status: 'ARCHIVED' } });
    try {
      await expect(runJob(manager.officeId, id)).rejects.toThrow('BIZ-007');
    } finally {
      await raw.legalFile.update({ where: { id: fileId }, data: { status: 'OPEN' } });
    }
    const failed = await http().get(`${base()}/${id}`).set(as(manager)).expect(200);
    expect(failed.body.data).toMatchObject({
      status: 'FAILED',
      errorCode: 'BIZ-007',
      documentId: null,
    });
  });
});
