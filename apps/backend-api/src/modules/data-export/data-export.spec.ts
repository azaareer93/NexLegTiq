import type { Request } from 'express';
import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { DataExportController } from './data-export.controller';
import { DataExportService } from './data-export.service';
import { csvCell, csvTable } from './export-csv';
import { EXPORT_DATASETS, NOT_EXPORTED } from './export-datasets';
import { ExportReveal } from './export-reveal';
import { OfficeExportBuilder } from './office-export.builder';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import type { MailService } from '../../common/mail/mail.service';
import type { QueueProducer } from '../../common/queue/queue-producer';
import type { StorageService } from '../../common/storage/storage.service';
import type { AppConfig } from '../../config/app-config';
import type { PrismaService } from '../../database/prisma.service';
import { REFERENCE_MODELS, TENANT_MODELS } from '../../database/tenant-models';
import type { UnitOfWork } from '../../database/unit-of-work';

const ID = '01920000-0000-7000-8000-0000000000e1';
const NOW = new Date('2026-11-15T10:00:00.000Z');
const row = (extra: object = {}) => ({
  id: ID,
  status: 'QUEUED',
  sizeBytes: null,
  checksum: null,
  errorCode: null,
  expiresAt: null,
  createdAt: NOW,
  completedAt: null,
  requestedBy: { id: ID, fullName: 'Layla' },
  ...extra,
});
const cipherWith = (
  version: number,
  key: string,
  retired: { version: number; key: string }[] = [],
) =>
  new FieldCipher({
    encryptionKeys: { current: { version, key }, retired },
  } as unknown as AppConfig);
const cipher = cipherWith(1, 'ab'.repeat(32));
/** A tenant-scoped client mock whose tables not given are empty. */
const withEmptyTables = <T extends object>(tables: T): T =>
  new Proxy(tables, {
    get: (target, key) =>
      key in target
        ? target[key as keyof T]
        : { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
  });
const cls = (store: Partial<RequestContext> = { officeId: 'o1' as never, userId: 'u1' as never }) =>
  ({ get: (k: keyof RequestContext) => store[k] }) as unknown as ClsService<RequestContext>;

function service(db: object, storage: object = {}) {
  const after: (() => unknown)[] = [];
  const audit = { log: jest.fn() };
  const queues = { enqueue: jest.fn() };
  const svc = new DataExportService(
    { db } as unknown as PrismaService,
    {
      run: async (work: (tx: unknown, a: (fn: () => unknown) => void) => unknown) => {
        const out = await work(db, (fn) => after.push(fn));
        for (const fn of after) await fn();
        return out;
      },
    } as unknown as UnitOfWork,
    queues as unknown as QueueProducer,
    audit as unknown as AuditService,
    storage as unknown as StorageService,
    cls(),
    cipher,
  );
  return { svc, audit, queues };
}

describe('DataExportService (D-184)', () => {
  it('should answer with the export being prepared, else create, audit and queue one', async () => {
    const running = service({ officeExport: { findFirst: jest.fn().mockResolvedValue(row()) } });
    await expect(running.svc.request({})).resolves.toMatchObject({ id: ID, status: 'QUEUED' });
    expect(running.queues.enqueue).not.toHaveBeenCalled();
    const fresh = service({
      officeExport: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(row()),
      },
    });
    await fresh.svc.request({ ip: '1.2.3.4' });
    expect(fresh.audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'EXPORT', entityType: 'OfficeExport' }),
      { ip: '1.2.3.4' },
    );
    expect(fresh.queues.enqueue).toHaveBeenCalledWith('report', 'office-export', { exportId: ID });
  });

  it('should list, and link only a ready unexpired export', async () => {
    const ready = row({
      status: 'READY',
      storageKey: 'o1/exports/x.zip',
      sizeBytes: 10n,
      expiresAt: new Date(Date.now() + 60_000),
      completedAt: NOW,
    });
    const findFirst = jest.fn().mockResolvedValue(ready);
    const presigned = jest.fn().mockResolvedValue('https://s3.test/x');
    const { svc, audit } = service(
      { officeExport: { findFirst, findMany: jest.fn().mockResolvedValue([ready, row()]) } },
      { presignedGetUrl: presigned },
    );
    await expect(svc.list()).resolves.toEqual([
      expect.objectContaining({ sizeBytes: '10' }),
      expect.objectContaining({ sizeBytes: null, expiresAt: null, completedAt: null }),
    ]);
    await expect(svc.download(ID, {})).resolves.toEqual({
      downloadUrl: 'https://s3.test/x',
      expiresIn: 900,
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'DOWNLOAD' }),
      {},
    );
    findFirst.mockResolvedValueOnce({ ...ready, expiresAt: new Date(Date.now() - 1) });
    await expect(svc.download(ID, {})).rejects.toMatchObject({ code: 'BIZ-026' });
    findFirst.mockResolvedValueOnce({ ...ready, status: 'FAILED' });
    await expect(svc.download(ID, {})).rejects.toMatchObject({ code: 'BIZ-026' });
    findFirst.mockResolvedValueOnce(null);
    await expect(svc.download(ID, {})).rejects.toMatchObject({ code: 'RES-001' });
  });

  it("should export the user's own data, audited", async () => {
    const { svc, audit } = service({
      user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'u1', fullName: 'Omar' }) },
      task: { findMany: jest.fn().mockResolvedValue([{ id: 't1', big: 5n }]) },
      timeEntry: { findMany: jest.fn().mockResolvedValue([]) },
      fileNote: { findMany: jest.fn().mockResolvedValue([]) },
      voiceNote: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    });
    expect(await svc.userExport({})).toMatchObject({
      profile: { fullName: 'Omar' },
      tasks: [{ big: '5' }],
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entityType: 'User' }),
      {},
    );
  });

  it('should hand calls to the service with or without a request context', async () => {
    const exports = {
      request: jest.fn().mockResolvedValue(row()),
      list: jest.fn().mockResolvedValue([]),
      download: jest.fn().mockResolvedValue({}),
      userExport: jest.fn().mockResolvedValue({}),
    };
    const make = (active: boolean) =>
      new DataExportController(
        exports as unknown as DataExportService,
        { isActive: () => active, getId: () => 'r1' } as unknown as ClsService,
      );
    const req = { ip: '127.0.0.1', get: () => undefined } as unknown as Request;
    await make(true).request(req);
    await make(false).list();
    await make(true).download(ID, req);
    await expect(make(false).userExport(req)).resolves.toEqual({});
    expect(exports.request).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'r1' }));
  });
});

describe('export CSV', () => {
  it('should quote, defuse formulas and write dates and objects as text', () => {
    expect(csvCell('=1+1')).toBe(`"'=1+1"`);
    expect(csvCell(NOW)).toBe('"2026-11-15T10:00:00.000Z"');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvCell(null)).toBe('""');
    // A Prisma Decimal prints as its value, not as JSON.
    expect(csvCell({ toFixed: () => '1.50', toString: () => '1.50' })).toBe('"1.50"');
    expect(csvCell(7)).toBe('"7"');
    expect(csvTable(['a'], [{ a: 'x' }]).endsWith('"a"\r\n"x"\r\n')).toBe(true);
  });
});

describe('OfficeExportBuilder runs (D-184)', () => {
  function builder(found: object | null, build: () => Promise<unknown>) {
    const update = jest.fn().mockResolvedValue({
      requestedBy: { fullName: 'Layla', email: 'l@example.test', uiLanguage: 'EN' },
    });
    const db = {
      officeExport: { findFirst: jest.fn().mockResolvedValue(found), update },
      office: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const mail = { send: jest.fn().mockRejectedValue(new Error('smtp down')) };
    const logger = { setContext: jest.fn(), warn: jest.fn() };
    const b = new OfficeExportBuilder(
      { db } as unknown as PrismaService,
      {} as StorageService,
      mail as unknown as MailService,
      { mail: { officeAppUrl: 'https://app.test' } } as unknown as AppConfig,
      cls(),
      logger as unknown as PinoLogger,
      cipher,
    );
    jest
      .spyOn(b as unknown as { build: () => Promise<unknown> }, 'build')
      .mockImplementation(build);
    return { b, update, mail, logger };
  }

  it('should skip a missing or finished export', async () => {
    await expect(builder(null, jest.fn()).b.run({ exportId: ID })).resolves.toEqual({ skipped: 1 });
    await expect(builder({ status: 'READY' }, jest.fn()).b.run({ exportId: ID })).resolves.toEqual({
      skipped: 1,
    });
  });

  it('should mark it ready and email the requester, a lost email only logged', async () => {
    const { b, update, mail, logger } = builder({ status: 'QUEUED' }, () =>
      Promise.resolve({ key: 'o1/exports/x.zip', bytes: 12, checksum: 'a'.repeat(64) }),
    );
    await expect(b.run({ exportId: ID })).resolves.toEqual({ exportId: ID, bytes: 12 });
    expect(update.mock.calls[1][0].data).toMatchObject({ status: 'READY', sizeBytes: 12n });
    expect(mail.send).toHaveBeenCalledWith(
      'l@example.test',
      'export-ready',
      'EN',
      expect.objectContaining({
        link: `https://app.test/settings?export=${ID}`,
        officeName: 'NexLegTiq',
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(logger.warn).toHaveBeenCalled();
  });

  it('should mark it failed and let the job retry', async () => {
    const { b, update } = builder({ status: 'QUEUED' }, () =>
      Promise.reject(new Error('storage down')),
    );
    await expect(b.run({ exportId: ID })).rejects.toThrow('storage down');
    expect(update.mock.calls.at(-1)?.[0].data).toEqual({ status: 'FAILED', errorCode: 'SYS-001' });
  });
});

describe('OfficeExportBuilder build (D-184)', () => {
  it('should zip every entity, the CSVs and the documents under their folders, to the office storage key', async () => {
    const { Readable } = await import('node:stream');
    const list = (rows: unknown[] = []) => ({ findMany: jest.fn().mockResolvedValue(rows) });
    const db = withEmptyTables({
      officeExport: {
        findFirst: jest.fn().mockResolvedValue({ status: 'QUEUED' }),
        update: jest.fn().mockResolvedValue({
          requestedBy: { fullName: 'Layla', email: 'l@example.test', uiLanguage: 'AR' },
        }),
      },
      office: {
        findMany: jest.fn().mockResolvedValue([{ id: 'o1' }]),
        findFirst: jest.fn().mockResolvedValue({ name: 'Haddad' }),
      },
      officeSettings: list(),
      user: list([{ id: 'u1', fullName: 'Layla' }]),
      client: list([{ displayName: '=cmd', size: 3n }]),
      legalFile: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ id: 'f1', fileNumber: '2026/LIT/1', title: 'Rent' }])
          .mockResolvedValueOnce([{ id: 'f1', fileNumber: '2026/LIT/1' }]),
      },
      fileClient: list(),
      fileTeamMember: list(),
      fileParty: list(),
      session: list(),
      task: list(),
      documentFolder: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { id: 'p', parentId: null, name: null, systemKey: 'EVIDENCE' },
            { id: 'c', parentId: 'p', name: 'Photos: day 1', systemKey: null },
          ]),
      },
      document: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              id: 'd1aaaaaaaa',
              fileId: 'f1',
              folderId: 'c',
              originalFilename: 'a\u0001b?.pdf',
              storageKey: 'o1/f1/d1',
              checksumSha256: 'c'.repeat(64),
              sizeBytes: 4n,
            },
            {
              id: 'd2bbbbbbbb',
              fileId: 'gone',
              folderId: null,
              originalFilename: '',
              storageKey: 'o1/f1/d2',
              checksumSha256: 'd'.repeat(64),
              sizeBytes: 2n,
            },
          ]),
      },
      fileNote: list(),
      voiceNote: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(
            ['v1', 'v2'].map((id) => ({
              id,
              originalFilename: 'after/hearing.webm',
              storageKey: `o1/f1/${id}`,
              checksumSha256: 'e'.repeat(64),
              sizeBytes: 3n,
              file: { fileNumber: '2026/LIT/1' },
            })),
          ),
      },
      timeEntry: list(),
      invoice: list(),
      invoiceLineItem: list(),
      retainerEntry: list(),
      witness: list(),
      witnessStatement: list(),
      fileProcessTracker: list(),
      fileClaim: list(),
      evidenceSuggestion: list(),
      caseTimelineEvent: list(),
      auditLog: list(),
    });
    let zipped = Buffer.alloc(0);
    const storage = {
      keyFor: (...parts: string[]) => ['o1', ...parts].join('/'),
      getStream: jest
        .fn()
        .mockImplementation((key: string) =>
          key === 'o1/f1/v2'
            ? Promise.reject(new ResourceNotFoundException())
            : Promise.resolve(Readable.from([Buffer.from('PDF')])),
        ),
      put: jest.fn().mockImplementation(async (_key: string, body: NodeJS.ReadableStream) => {
        const chunks: Buffer[] = [];
        for await (const c of body) chunks.push(c as Buffer);
        zipped = Buffer.concat(chunks);
      }),
    };
    const b = new OfficeExportBuilder(
      { db } as unknown as PrismaService,
      storage as unknown as StorageService,
      { send: jest.fn().mockResolvedValue(undefined) } as unknown as MailService,
      { mail: { officeAppUrl: 'https://app.test' } } as unknown as AppConfig,
      cls(),
      { setContext: jest.fn(), warn: jest.fn() } as unknown as PinoLogger,
      cipher,
    );
    const done = await b.run({ exportId: ID });
    expect(storage.put).toHaveBeenCalledWith(`o1/exports/${ID}.zip`, expect.anything(), {
      contentType: 'application/zip',
    });
    expect(done).toMatchObject({ exportId: ID, bytes: zipped.length });
    const names = zipped.toString('latin1');
    expect(names).toContain('data/clients.json');
    expect(names).toContain('data/parties.json');
    expect(names).toContain('data/portalMessages.json');
    expect(names).toContain('csv/invoices.csv');
    expect(names).toContain('documents/2026_LIT_1/EVIDENCE/Photos_ day 1/d1aaaaaa-a_b_.pdf');
    expect(names).toContain('documents/gone/d2bbbbbb-_');
    expect(names).toContain('voice-notes/2026_LIT_1/v1-after_hearing.webm');
    // One deleted while the export was built is an empty entry, not a failed export (D-291).
    expect(names).toContain('voice-notes/2026_LIT_1/v2-after_hearing.webm');
    expect(storage.getStream).toHaveBeenCalledTimes(4);
  });

  it('should refuse to run without an office in the context', async () => {
    const b = new OfficeExportBuilder(
      { db: {} } as unknown as PrismaService,
      {} as StorageService,
      {} as MailService,
      {} as AppConfig,
      cls({}),
      { setContext: jest.fn() } as unknown as PinoLogger,
      cipher,
    );
    await expect(b.datasets()).rejects.toThrow('No office');
  });
});

describe('DataExportService without a caller', () => {
  it('should refuse to start or export without an office user in the context', async () => {
    const db = {
      officeExport: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
      user: { findUniqueOrThrow: jest.fn() },
    };
    const svc = new DataExportService(
      { db } as unknown as PrismaService,
      {
        run: (work: (tx: unknown, a: () => void) => unknown) => work(db, () => undefined),
      } as unknown as UnitOfWork,
      {} as QueueProducer,
      { log: jest.fn() } as unknown as AuditService,
      {} as StorageService,
      cls({}),
      cipher,
    );
    await expect(svc.request({})).rejects.toThrow('No office');
    await expect(svc.userExport({})).rejects.toThrow('No user');
  });
});

describe('OfficeExportBuilder folders (D-184)', () => {
  it('should stop a folder path at ten levels, even on a cycle', async () => {
    const db = {
      document: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'd1aaaaaaaa',
            fileId: 'f1',
            folderId: 'a',
            originalFilename: 'x.pdf',
            storageKey: 'o1/f1/d1',
            checksumSha256: 'c'.repeat(64),
            sizeBytes: 1n,
          },
        ]),
      },
      documentFolder: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'a', parentId: 'b', name: 'A', systemKey: null },
          { id: 'b', parentId: 'a', name: 'B', systemKey: null },
        ]),
      },
      legalFile: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const b = new OfficeExportBuilder(
      { db } as unknown as PrismaService,
      {} as StorageService,
      {} as MailService,
      {} as AppConfig,
      cls(),
      { setContext: jest.fn() } as unknown as PinoLogger,
      cipher,
    );
    const manifest: { path: string }[] = [];
    const zip = { addReadStreamLazy: jest.fn() };
    await (b as unknown as { documents: (z: unknown, m: unknown[]) => Promise<void> }).documents(
      zip,
      manifest,
    );
    expect(manifest[0]?.path.split('/')).toHaveLength(13);
  });
});

describe('Export decryption (D-296)', () => {
  const office = 'o1';
  const seal = (value: string, context: string, c: FieldCipher = cipher) =>
    c.encrypt(value, context);

  it("should give back the text of the office's encrypted columns, a legacy plaintext id as it is", () => {
    const reveal = new ExportReveal(cipher, office);
    expect(
      reveal.clients([
        {
          id: 'c1',
          displayName: 'Mine',
          nationalId: seal('401234567', CipherContexts.client('nationalId', office, 'c1')),
          taxId: null,
        },
      ]),
    ).toEqual([{ id: 'c1', displayName: 'Mine', nationalId: '401234567', taxId: null }]);
    expect(
      reveal.parties([
        {
          id: 'p1',
          nationalId: seal('900000001', CipherContexts.party('nationalId', office, 'p1')),
          taxId: '562100',
          notes: seal('Hostile witness', CipherContexts.party('notes', office, 'p1')),
        },
      ]),
    ).toEqual([{ id: 'p1', nationalId: '900000001', taxId: '562100', notes: 'Hostile witness' }]);
    expect(
      reveal.notes([
        {
          id: 'n1',
          isConfidential: true,
          body: seal('Settle below 5,000', CipherContexts.note(office, 'n1')),
        },
        // Only confidential notes are encrypted: an open note keeps its text, even one that looks like a prefix.
        { id: 'n2', isConfidential: false, body: 'v1:agenda' },
      ]),
    ).toEqual([
      { id: 'n1', isConfidential: true, body: 'Settle below 5,000' },
      { id: 'n2', isConfidential: false, body: 'v1:agenda' },
    ]);
    expect(
      reveal.portalMessages([
        {
          id: 'm1',
          threadId: 't1',
          body: seal('When is the hearing?', CipherContexts.portalMessage(office, 't1', 'm1')),
        },
      ]),
    ).toEqual([{ id: 'm1', threadId: 't1', body: 'When is the hearing?' }]);
    expect(reveal.unreadable).toEqual([]);
  });

  it("should read a value under a retired key, and never one bound to another office's row", () => {
    const old = cipherWith(1, 'cd'.repeat(32));
    const rotated = cipherWith(2, 'ab'.repeat(32), [{ version: 1, key: 'cd'.repeat(32) }]);
    const reveal = new ExportReveal(rotated, office);
    const [client] = reveal.clients([
      {
        id: 'c1',
        nationalId: seal('401234567', CipherContexts.client('nationalId', office, 'c1'), old),
        // Copied from another office: its context names that office, so it does not decrypt here.
        taxId: seal('562100', CipherContexts.client('taxId', 'o2', 'c1'), rotated),
      },
    ]);
    expect(client).toMatchObject({ nationalId: '401234567', taxId: null });
    expect(reveal.unreadable).toEqual([{ entity: 'clients', id: 'c1', field: 'taxId' }]);
  });

  it('should keep going past a value it cannot decrypt, naming only its row and column', () => {
    const reveal = new ExportReveal(cipher, office);
    const out = reveal.portalMessages([
      { id: 'm1', threadId: 't1', body: 'v9:unknown-key' },
      {
        id: 'm2',
        threadId: 't1',
        body: seal('ok', CipherContexts.portalMessage(office, 't1', 'm2')),
      },
    ]);
    expect(out.map((m) => m['body'])).toEqual([null, 'ok']);
    expect(reveal.unreadable).toEqual([{ entity: 'portalMessages', id: 'm1', field: 'body' }]);
    expect(JSON.stringify(reveal.unreadable)).not.toContain('v9:');
  });
});

describe('OfficeExportBuilder coverage (D-296)', () => {
  const exported = Object.values(EXPORT_DATASETS).map((dataset) => dataset.model as string);
  const leftOut = Object.keys(NOT_EXPORTED);
  const office = ['Office', ...TENANT_MODELS, ...REFERENCE_MODELS] as string[];

  it("should export or name a reason for every one of the office's models, each once", () => {
    for (const model of office) {
      expect({ model, times: [...exported, ...leftOut].filter((m) => m === model).length }).toEqual(
        {
          model,
          times: 1,
        },
      );
    }
    expect([...exported, ...leftOut].filter((m) => !office.includes(m))).toEqual([]);
  });

  it('should read every dataset, decrypted, with no storage key, blind index or secret asked for', async () => {
    const officeId = 'o1';
    const findMany = new Map<string, jest.Mock>();
    const table = (rows: unknown[]) => ({ findMany: jest.fn().mockResolvedValue(rows) });
    const overrides: Record<string, { findMany: jest.Mock }> = {
      client: table([
        {
          id: 'c1',
          nationalId: cipher.encrypt(
            '401234567',
            CipherContexts.client('nationalId', officeId, 'c1'),
          ),
          taxId: null,
        },
      ]),
      party: table([
        {
          id: 'p1',
          nationalId: null,
          taxId: null,
          notes: cipher.encrypt('Hostile', CipherContexts.party('notes', officeId, 'p1')),
        },
      ]),
      fileNote: table([
        {
          id: 'n1',
          isConfidential: true,
          body: cipher.encrypt('Private', CipherContexts.note(officeId, 'n1')),
        },
      ]),
      portalMessage: table([
        {
          id: 'm1',
          threadId: 't1',
          body: cipher.encrypt('Hello', CipherContexts.portalMessage(officeId, 't1', 'm1')),
        },
      ]),
    };
    const db = new Proxy(overrides, {
      get: (target, key: string) => {
        const found = target[key] ?? table([]);
        findMany.set(key, found.findMany);
        return found;
      },
    });
    const b = new OfficeExportBuilder(
      { db } as unknown as PrismaService,
      {} as StorageService,
      {} as MailService,
      {} as AppConfig,
      cls(),
      { setContext: jest.fn() } as unknown as PinoLogger,
      cipher,
    );
    const { tables, unreadable } = await b.datasets();
    expect(Object.keys(tables)).toEqual(Object.keys(EXPORT_DATASETS));
    expect(tables['clients']).toEqual([{ id: 'c1', nationalId: '401234567', taxId: null }]);
    expect(tables['parties']?.[0]).toMatchObject({ notes: 'Hostile' });
    expect(tables['notes']?.[0]).toMatchObject({ body: 'Private' });
    expect(tables['portalMessages']?.[0]).toMatchObject({ body: 'Hello' });
    expect(unreadable).toEqual([]);
    const asked = (model: string) => findMany.get(model)?.mock.calls[0]?.[0];
    for (const model of ['client', 'party']) {
      expect(asked(model)).toMatchObject({ omit: { nationalIdIndex: true, taxIdIndex: true } });
    }
    for (const model of ['document', 'documentVersion', 'voiceNote', 'clientUpload']) {
      expect(asked(model)).toMatchObject({ omit: { storageKey: true } });
    }
    expect(asked('user').select).not.toHaveProperty('passwordHash');
    expect(asked('user').select).not.toHaveProperty('mfaSecret');
    // Reference tables: the office's own rows only, not the platform's seeded ones.
    for (const model of ['court', 'judge', 'localCourtProcess', 'documentTemplate']) {
      expect(asked(model)).toEqual({ where: { officeId } });
    }
  });
});

describe('DataExportService user export (D-296)', () => {
  it("should decrypt the caller's confidential notes", async () => {
    const { svc } = service({
      user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'u1' }) },
      task: { findMany: jest.fn().mockResolvedValue([]) },
      timeEntry: { findMany: jest.fn().mockResolvedValue([]) },
      fileNote: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'n1',
            isConfidential: true,
            body: cipher.encrypt('Private', CipherContexts.note('o1', 'n1')),
          },
          { id: 'n2', isConfidential: true, body: 'v1:broken' },
        ]),
      },
      voiceNote: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    });
    expect(await svc.userExport({})).toMatchObject({
      notes: [
        { id: 'n1', body: 'Private' },
        { id: 'n2', body: null },
      ],
      unreadable: [{ entity: 'notes', id: 'n2', field: 'body' }],
    });
  });
});
