import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Request } from 'express';
import { ClsServiceManager } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { InboundEmailReceiver } from './inbound-email.receiver';
import { SAMPLE_PDF } from './inbound-email.test-helper';
import { MAX_ATTACHMENTS, readInboundForm } from './inbound-form';
import type { SpooledFile } from './inbound-form';
import { signMailgun } from './mailgun-signature';
import type { ReplayGuard } from './replay-guard';
import type { RequestContext } from '../../common/context/request-context';
import type { QueueProducer } from '../../common/queue/queue-producer';
import type { StorageService } from '../../common/storage/storage.service';
import { TenantRunner } from '../../common/tenancy/tenant-runner';
import type { AppConfig } from '../../config/app-config';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import { Prisma } from '../../generated/prisma/client';

jest.mock('./inbound-form', () => ({
  ...jest.requireActual('./inbound-form'),
  readInboundForm: jest.fn(),
}));

const KEY = 'ci-only-mailgun-signing-key';
const DOMAIN = 'in.example.test';
const TOKEN = 'abcdefghijklmnopqrstuvwxyz';
const OFFICE = '01920000-0000-7000-8000-00000000000a';
const dir = mkdtempSync(join(tmpdir(), 'nlq-receiver-spec-'));
const pdfPath = join(dir, 'notice.pdf');
writeFileSync(pdfPath, SAMPLE_PDF);

const pdf = (extra: Partial<SpooledFile> = {}): SpooledFile => ({
  filename: 'notice.pdf',
  path: pdfPath,
  sizeBytes: SAMPLE_PDF.length,
  checksumSha256: 'c'.repeat(64),
  head: SAMPLE_PDF,
  tooLarge: false,
  overCount: false,
  ...extra,
});

function signedFields(extra: Record<string, string> = {}): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const token = 't'.repeat(50);
  return {
    timestamp,
    token,
    signature: signMailgun(KEY, timestamp, token),
    recipient: `f-${TOKEN}@${DOMAIN}`,
    from: 'Sami <sami@office.test>',
    subject: 'Notice',
    'body-plain': 'The hearing moved.',
    'message-headers': JSON.stringify([['Message-Id', '<m1@office.test>']]),
    ...extra,
  };
}

const liveRow = (extra: object = {}) => ({
  officeId: OFFICE,
  fileId: 'f1',
  file: { deletedAt: null },
  office: { isActive: true, purgedAt: null, deletionScheduledFor: null },
  ...extra,
});

function setup({
  rows = [liveRow()] as object[],
  known = null as object | null,
  seen = false,
  createError = null as Error | null,
  putError = null as Error | null,
} = {}) {
  const cls = ClsServiceManager.getClsService<RequestContext>();
  const addresses = { findMany: jest.fn().mockResolvedValue(rows) };
  const db = { ingestedEmail: { findFirst: jest.fn().mockResolvedValue(known) } };
  const tx = {
    ingestedEmail: {
      create: createError ? jest.fn().mockRejectedValue(createError) : jest.fn(),
    },
    ingestedEmailAttachment: { createMany: jest.fn() },
  };
  const uow = {
    run: async (work: (t: object, after: (task: () => unknown) => void) => unknown) => {
      const after: (() => unknown)[] = [];
      const result = await work(tx, (task) => after.push(task));
      for (const task of after) await task();
      return result;
    },
  } as unknown as UnitOfWork;
  const storage = {
    keyFor: jest.fn((fileId: string, id: string, name: string) => `${fileId}/${id}/${name}`),
    put: putError ? jest.fn().mockRejectedValue(putError) : jest.fn(),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const queues = { enqueue: jest.fn() };
  const replays = { seen: jest.fn().mockResolvedValue(seen), remember: jest.fn() };
  const receiver = new InboundEmailReceiver(
    cls,
    { inboundEmail: { domain: DOMAIN, signingKey: KEY } } as unknown as AppConfig,
    { unscoped: () => ({ fileEmailAddress: addresses }), db } as unknown as PrismaService,
    new TenantRunner(cls),
    uow,
    storage as unknown as StorageService,
    queues as unknown as QueueProducer,
    replays as unknown as ReplayGuard,
    { setContext: jest.fn(), warn: jest.fn(), info: jest.fn() } as unknown as PinoLogger,
  );
  const cleanup = jest.fn();
  const post = (fields: Record<string, string>, files: SpooledFile[] = []) => {
    jest.mocked(readInboundForm).mockResolvedValueOnce({ fields, files, cleanup });
    return receiver.receive({} as Request);
  };
  return { receiver, post, tx, storage, queues, replays, addresses, cleanup };
}

const unique = () =>
  new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' });

describe('InboundEmailReceiver (flow)', () => {
  it('should record a signed email for its file, stage its attachments and queue the sender rule', async () => {
    const { post, tx, storage, queues, replays, cleanup } = setup();
    await expect(
      post(signedFields(), [
        pdf(),
        pdf({ filename: 'big.pdf', tooLarge: true, path: null }),
        pdf({ filename: 'notes.txt', head: Buffer.from([0, 1, 2, 3, 0xff]) }),
        pdf({ filename: 'extra.pdf', overCount: true, path: null }),
      ]),
    ).resolves.toEqual({ accepted: 1 });
    expect(tx.ingestedEmail.create.mock.calls[0][0].data).toMatchObject({
      officeId: OFFICE,
      fileId: 'f1',
      fromAddress: 'sami@office.test',
      subject: 'Notice',
    });
    const attachments = tx.ingestedEmailAttachment.createMany.mock.calls[0][0].data;
    expect(
      attachments.map((a: { status: string; skipReason: string | null }) => a.skipReason),
    ).toEqual([null, 'VAL-006', 'VAL-005', 'VAL-001']);
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(queues.enqueue).toHaveBeenCalledTimes(1);
    expect(replays.remember).toHaveBeenCalledWith('t'.repeat(50));
    expect(cleanup).toHaveBeenCalled();
  });

  it('should skip attachments past the limit, and record an email with none', async () => {
    const many = Array.from({ length: MAX_ATTACHMENTS + 1 }, () => pdf());
    const first = setup();
    await first.post(signedFields(), many);
    const statuses = first.tx.ingestedEmailAttachment.createMany.mock.calls[0][0].data.map(
      (a: { skipReason: string | null }) => a.skipReason,
    );
    expect(statuses.at(-1)).toBe('VAL-001');
    const bare = setup();
    await bare.post(signedFields({ from: '', sender: '' }));
    expect(bare.tx.ingestedEmailAttachment.createMany).not.toHaveBeenCalled();
    expect(bare.tx.ingestedEmail.create.mock.calls[0][0].data.fromAddress).toBe('');
  });

  it('should refuse a bad signature or a replayed one, and still clean up', async () => {
    const bad = setup();
    await expect(bad.post(signedFields({ signature: '0'.repeat(64) }))).rejects.toMatchObject({
      code: 'AUTH-003',
    });
    expect(bad.cleanup).toHaveBeenCalled();
    const replay = setup({ seen: true });
    await expect(replay.post(signedFields())).rejects.toMatchObject({ code: 'AUTH-003' });
    const noToken = setup();
    const fields = signedFields();
    await expect(noToken.post({ ...fields, token: '' })).rejects.toMatchObject({
      code: 'AUTH-003',
    });
  });

  it('should answer EXT-003 when no live file address is among the recipients', async () => {
    const none = setup();
    await expect(
      none.post(signedFields({ recipient: 'someone@else.test', To: '' })),
    ).rejects.toMatchObject({ code: 'EXT-003' });
    expect(none.addresses.findMany).not.toHaveBeenCalled();
    const dead = setup({
      rows: [
        liveRow({ file: { deletedAt: new Date() } }),
        liveRow({ office: { isActive: false, purgedAt: null, deletionScheduledFor: null } }),
        liveRow({ office: { isActive: true, purgedAt: new Date(), deletionScheduledFor: null } }),
        liveRow({ office: { isActive: true, purgedAt: null, deletionScheduledFor: new Date() } }),
      ],
    });
    await expect(dead.post(signedFields())).rejects.toMatchObject({ code: 'EXT-003' });
  });

  it('should read the file address from To and Cc when the provider sent no recipient', async () => {
    const { post, addresses } = setup();
    await expect(
      post(
        signedFields({ recipient: '', To: 'Desk <desk@office.test>', Cc: `f-${TOKEN}@${DOMAIN}` }),
      ),
    ).resolves.toEqual({ accepted: 1 });
    expect(addresses.findMany.mock.calls[0][0].where).toEqual({ token: { in: [TOKEN] } });
  });

  it('should not record a message already in the file, or one recorded by a parallel post', async () => {
    const known = setup({ known: { id: 'e0' } });
    await expect(known.post(signedFields(), [pdf()])).resolves.toEqual({ accepted: 0 });
    expect(known.storage.put).not.toHaveBeenCalled();
    const raced = setup({ createError: unique() });
    await expect(raced.post(signedFields(), [pdf()])).resolves.toEqual({ accepted: 0 });
    expect(raced.storage.delete).toHaveBeenCalledTimes(1);
  });

  it('should delete what it staged when recording or storing fails', async () => {
    const broken = setup({ createError: new Error('db down') });
    await expect(broken.post(signedFields(), [pdf()])).rejects.toThrow('db down');
    expect(broken.storage.delete).toHaveBeenCalledTimes(1);
    expect(broken.replays.remember).not.toHaveBeenCalled();
    const storeFails = setup({ putError: new Error('s3 down') });
    await expect(storeFails.post(signedFields(), [pdf()])).rejects.toThrow('s3 down');
    expect(storeFails.tx.ingestedEmail.create).not.toHaveBeenCalled();
  });
});
