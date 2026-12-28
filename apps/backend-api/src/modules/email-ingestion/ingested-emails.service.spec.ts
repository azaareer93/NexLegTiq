import type { ClsService } from 'nestjs-cls';

import type { EmailImporter } from './email-import';
import { FileEmailAddressService } from './file-email-address.service';
import { IngestedEmailsService } from './ingested-emails.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  PermissionDeniedException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import type { StorageService } from '../../common/storage/storage.service';
import type { AppConfig } from '../../config/app-config';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import { Prisma } from '../../generated/prisma/client';
import { lockFile } from '../file-participants/file-lock';
import type { CaseAccessService } from '../legal-files/case-access.service';

jest.mock('../file-participants/file-lock', () => ({ lockFile: jest.fn() }));

const OFFICE = 'o1';
const FILE = 'f1';

const cls = (values: Record<string, unknown>) =>
  ({ get: (key: string) => values[key] }) as unknown as ClsService<RequestContext>;

const uowOver = (tx: object) =>
  ({
    run: async (work: (t: object, after: (task: () => unknown) => void) => unknown) => {
      const after: (() => unknown)[] = [];
      const result = await work(tx, (task) => after.push(task));
      for (const task of after) await task();
      return result;
    },
  }) as unknown as UnitOfWork;

const row = (extra: object = {}) => ({
  id: 'e1',
  status: 'ACCEPTED',
  quarantineReason: null,
  fromAddress: 'sami@office.test',
  fromName: null,
  subject: 'Notice',
  sentAt: null,
  receivedAt: new Date('2026-12-27T08:00:00Z'),
  bodyPurgedAt: new Date('2026-12-28T08:00:00Z'),
  senderUser: null,
  file: { id: FILE, fileNumber: '2026-LIT-00007', title: 'Land dispute' },
  attachments: [
    {
      id: 'a1',
      originalFilename: 'notice.pdf',
      sizeBytes: 2048n,
      status: 'IMPORTED',
      skipReason: null,
      documentId: 'd1',
    },
  ],
  toAddresses: ['f-x@in.test'],
  ccAddresses: [],
  bodyText: null,
  senderVerified: true,
  spamFlagged: false,
  fileId: FILE,
  ...extra,
});

function emails({
  values = { officeId: OFFICE, userId: 'u1' } as Record<string, unknown>,
  found = row() as object | null,
  locked = row({ status: 'QUARANTINED', quarantineReason: 'UNKNOWN_SENDER' }) as object | null,
} = {}) {
  const ingestedEmail = {
    findMany: jest.fn().mockResolvedValue([row()]),
    findFirst: jest.fn().mockResolvedValue(found),
    findFirstOrThrow: jest.fn().mockResolvedValue(row()),
  };
  const tx = {
    $queryRaw: jest.fn(),
    ingestedEmail: { findFirst: jest.fn().mockResolvedValue(locked), update: jest.fn() },
    ingestedEmailAttachment: {
      findMany: jest.fn().mockResolvedValue([{ storageKey: 'k1' }, { storageKey: null }]),
      updateMany: jest.fn(),
    },
  };
  const access = { assertFileAccess: jest.fn() };
  const importer = { import: jest.fn().mockResolvedValue(1) };
  const storage = { delete: jest.fn() };
  const audit = { log: jest.fn() };
  const service = new IngestedEmailsService(
    cls(values),
    { db: { ingestedEmail } } as unknown as PrismaService,
    uowOver(tx),
    access as unknown as CaseAccessService,
    importer as unknown as EmailImporter,
    storage as unknown as StorageService,
    audit as unknown as AuditService,
  );
  return { service, ingestedEmail, tx, access, importer, storage, audit };
}

describe('IngestedEmailsService', () => {
  it("should list a file's accepted emails after checking access, without the file", async () => {
    const { service, access, ingestedEmail } = emails();
    const [email] = await service.listForFile(FILE);
    expect(access.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(ingestedEmail.findMany.mock.calls[0][0].where).toEqual({
      fileId: FILE,
      status: 'ACCEPTED',
    });
    expect(email).toMatchObject({
      file: null,
      bodyRemoved: true,
      sentAt: null,
      attachments: [{ filename: 'notice.pdf', sizeBytes: 2048 }],
    });
  });

  it('should read one email of the file, or 404', async () => {
    const { service } = emails();
    await expect(service.getForFile(FILE, 'e1')).resolves.toMatchObject({
      bodyText: null,
      senderVerified: true,
      file: null,
    });
    const missing = emails({ found: null });
    await expect(missing.service.getForFile(FILE, 'e2')).rejects.toBeInstanceOf(
      ResourceNotFoundException,
    );
  });

  it('should list and read the quarantine with the file named', async () => {
    const { service } = emails({ found: row({ status: 'QUARANTINED', sentAt: new Date(0) }) });
    const [held] = await service.listQuarantine();
    expect(held?.file?.id).toBe(FILE);
    await expect(service.getQuarantined('e1')).resolves.toMatchObject({
      sentAt: '1970-01-01T00:00:00.000Z',
    });
    const missing = emails({ found: null });
    await expect(missing.service.getQuarantined('e2')).rejects.toBeInstanceOf(
      ResourceNotFoundException,
    );
  });

  it('should accept a held email into its file under the file lock, import it and audit it', async () => {
    const { service, tx, importer, audit } = emails();
    await service.accept('e1');
    expect(lockFile).toHaveBeenCalledWith(tx, OFFICE, FILE);
    expect(tx.ingestedEmail.update.mock.calls[0][0].data).toMatchObject({
      status: 'ACCEPTED',
      quarantineReason: null,
      reviewedById: 'u1',
    });
    expect(importer.import.mock.calls[0][2]).toMatchObject({ emailId: 'e1', uploaderId: 'u1' });
    expect(audit.log.mock.calls[0][1].newValues).toMatchObject({
      status: 'ACCEPTED',
      documents: 1,
    });
  });

  it('should drop a held email, discard its staged attachments after commit and keep the record', async () => {
    const { service, tx, storage, audit } = emails();
    await service.drop('e1');
    expect(tx.ingestedEmailAttachment.updateMany.mock.calls[0][0].data).toEqual({
      status: 'DISCARDED',
      storageKey: null,
    });
    expect(tx.ingestedEmail.update.mock.calls[0][0].data).toMatchObject({
      status: 'DROPPED',
      bodyText: null,
    });
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith('k1');
    expect(audit.log.mock.calls[0][1].newValues.status).toBe('DROPPED');
  });

  it('should answer 404 for an unknown email and BIZ-037 for one already reviewed', async () => {
    await expect(emails({ locked: null }).service.drop('e9')).rejects.toBeInstanceOf(
      ResourceNotFoundException,
    );
    const reviewed = emails({ locked: row({ status: 'ACCEPTED' }) });
    await expect(reviewed.service.accept('e1')).rejects.toBeInstanceOf(BusinessRuleException);
  });

  it('should refuse to review outside a user and office context', async () => {
    await expect(emails({ values: { officeId: OFFICE } }).service.drop('e1')).rejects.toThrow(
      'No user',
    );
    await expect(emails({ values: { userId: 'u1' } }).service.accept('e1')).rejects.toThrow(
      'No office',
    );
  });
});

function addresses({
  domain = 'in.example.test' as string | null,
  permissions = ['manage:office'] as string[],
  existing = { token: 'abcdefghijklmnopqrstuvwxyz', rotatedAt: null } as object | null,
  createError = null as Error | null,
  officeId = OFFICE as string,
} = {}) {
  const fileEmailAddress = {
    findFirst: jest.fn().mockResolvedValue(existing),
    findFirstOrThrow: jest
      .fn()
      .mockResolvedValue({ token: 'zzzzzzzzzzzzzzzzzzzzzzzzzz', rotatedAt: null }),
    create: createError
      ? jest.fn().mockRejectedValue(createError)
      : jest
          .fn()
          .mockImplementation(({ data }: { data: object }) => ({ rotatedAt: null, ...data })),
  };
  const tx = {
    fileEmailAddress: {
      upsert: jest
        .fn()
        .mockImplementation(({ create }: { create: object }) => ({ id: 'a1', ...create })),
    },
  };
  const access = { assertFileAccess: jest.fn() };
  const audit = { log: jest.fn() };
  const service = new FileEmailAddressService(
    cls({ officeId, permissions }),
    { inboundEmail: domain ? { domain, signingKey: 'k' } : null } as unknown as AppConfig,
    { db: { fileEmailAddress } } as unknown as PrismaService,
    uowOver(tx),
    access as unknown as CaseAccessService,
    audit as unknown as AuditService,
  );
  return { service, fileEmailAddress, tx, access, audit };
}

describe('FileEmailAddressService', () => {
  it('should show the existing address, and whether the reader may replace it', async () => {
    const { service } = addresses({ permissions: [] });
    await expect(service.get(FILE)).resolves.toEqual({
      enabled: true,
      address: 'f-abcdefghijklmnopqrstuvwxyz@in.example.test',
      rotatedAt: null,
      canRotate: false,
    });
  });

  it('should say off, after checking access, while intake is switched off', async () => {
    const { service, access, fileEmailAddress } = addresses({ domain: null });
    await expect(service.get(FILE)).resolves.toMatchObject({ enabled: false, address: null });
    expect(access.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(fileEmailAddress.findFirst).not.toHaveBeenCalled();
    await expect(service.rotate(FILE)).resolves.toMatchObject({ enabled: false });
  });

  it('should make the address on first look, and read the other one when two looks race', async () => {
    const first = addresses({ existing: null });
    const made = await first.service.get(FILE);
    expect(made.address).toMatch(/^f-[a-z2-7]{26}@in\.example\.test$/);
    expect(first.fileEmailAddress.create.mock.calls[0][0].data).toMatchObject({
      officeId: OFFICE,
      fileId: FILE,
    });
    const race = new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: 'test',
    });
    const raced = addresses({ existing: null, createError: race });
    await expect(raced.service.get(FILE)).resolves.toMatchObject({
      address: 'f-zzzzzzzzzzzzzzzzzzzzzzzzzz@in.example.test',
    });
    const broken = addresses({ existing: null, createError: new Error('db down') });
    await expect(broken.service.get(FILE)).rejects.toThrow('db down');
    const noOffice = addresses({ existing: null, officeId: '' });
    await expect(noOffice.service.get(FILE)).rejects.toThrow('No office');
  });

  it('should let only the office manager replace the address, auditing it without the token', async () => {
    await expect(addresses({ permissions: [] }).service.rotate(FILE)).rejects.toBeInstanceOf(
      PermissionDeniedException,
    );
    const { service, audit } = addresses();
    const rotated = await service.rotate(FILE);
    expect(rotated.rotatedAt).not.toBeNull();
    expect(rotated.canRotate).toBe(true);
    expect(audit.log.mock.calls[0][1].newValues).toEqual({ fileId: FILE, rotated: true });
  });
});
