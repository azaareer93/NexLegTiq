import type { ClsService } from 'nestjs-cls';

import { DocumentTemplatesService } from './document-templates.service';
import { PlatformTemplatesService } from './platform-templates.service';
import type { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import {
  PermissionDeniedException,
  ResourceNotFoundException,
  ValidationException,
} from '../../common/errors/app.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { PlatformAuditService } from '../platform-auth/platform-audit.service';

const NOW = new Date('2026-12-02T10:00:00Z');
const CLIENT = { ip: '127.0.0.1', userAgent: 'jest', requestId: 'req-12345678' };
const row = (officeId: string | null, overrides: Record<string, unknown> = {}) => ({
  id: 't1',
  officeId,
  nameAr: 'نموذج',
  nameEn: null,
  category: 'NDA',
  language: 'AR',
  country: null,
  body: '<p>{{today}}</p>',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});
const input = {
  nameAr: 'نموذج',
  category: 'NDA' as const,
  language: 'AR' as const,
  body: '<p>x</p>',
};

function setup(officeId: string | null = 'office-1') {
  const documentTemplate = {
    findMany: jest.fn().mockResolvedValue([row(null)]),
    findFirst: jest.fn(),
    count: jest.fn().mockResolvedValue(1),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    delete: jest.fn().mockResolvedValue({}),
  };
  const db = { documentTemplate };
  const prisma = {
    db,
    unscoped: () => ({ ...db, $transaction: (work: (tx: unknown) => unknown) => work(db) }),
  } as unknown as PrismaService;
  const uow = { run: (work: (tx: unknown) => unknown) => work(db) } as unknown as UnitOfWork;
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const cls = { get: () => officeId ?? undefined } as unknown as ClsService<RequestContext>;
  const platformAudit = { log: jest.fn().mockResolvedValue(undefined) };
  return {
    documentTemplate,
    audit,
    platformAudit,
    office: new DocumentTemplatesService(prisma, uow, audit as unknown as AuditService, cls),
    platform: new PlatformTemplatesService(
      prisma,
      platformAudit as unknown as PlatformAuditService,
    ),
  };
}

describe('DocumentTemplatesService', () => {
  it('should list with filters, source and pagination', async () => {
    const { office, documentTemplate } = setup();
    const result = await office.list({
      category: 'NDA',
      language: 'AR',
      country: 'PALESTINE',
      search: 'x',
      source: 'PLATFORM',
      page: 2,
      limit: 10,
    });
    expect(result.items[0]).toMatchObject({ id: 't1', isPlatform: true });
    expect(documentTemplate.findMany.mock.calls[0][0]).toMatchObject({
      where: { category: 'NDA', language: 'AR', officeId: null },
      skip: 10,
      take: 10,
    });
    await office.list({ source: 'OFFICE', page: 1, limit: 10 });
    expect(documentTemplate.findMany.mock.calls[1][0].where).toEqual({
      officeId: 'office-1',
    });
  });

  it('should create a sanitized office template and audit it without the body text', async () => {
    const { office, documentTemplate, audit } = setup();
    documentTemplate.create.mockResolvedValue(row('office-1'));
    await office.create({ ...input, body: '<p onclick="x">x</p>' });
    expect(documentTemplate.create.mock.calls[0][0].data).toMatchObject({
      officeId: 'office-1',
      body: '<p>x</p>',
    });
    expect(audit.log.mock.calls[0][1]).toMatchObject({
      action: 'CREATE',
      newValues: { nameAr: 'نموذج', bodyLength: 8 },
    });
    expect(audit.log.mock.calls[0][1].newValues).not.toHaveProperty('body');
  });

  it('should reject a body whose fields join after sanitizing, or that sanitizes to nothing', async () => {
    const { office } = setup();
    await expect(office.create({ ...input, body: '{<a></a>{client.x}<a></a>}' })).rejects.toThrow(
      ValidationException,
    );
    await expect(office.create({ ...input, body: '{<a></a>{x' })).rejects.toThrow(
      ValidationException,
    );
    await expect(office.create({ ...input, body: '<script>x</script>' })).rejects.toThrow(
      ValidationException,
    );
  });

  it('should duplicate a visible template into the office', async () => {
    const { office, documentTemplate, audit } = setup();
    documentTemplate.findFirst.mockResolvedValue(row(null, { nameEn: 'NDA' }));
    documentTemplate.create.mockResolvedValue(row('office-1'));
    await office.duplicate('t1', {});
    expect(documentTemplate.create.mock.calls[0][0].data).toMatchObject({
      officeId: 'office-1',
      nameAr: 'نموذج',
      nameEn: 'NDA',
    });
    expect(audit.log.mock.calls[0][1].newValues).toMatchObject({ duplicatedFrom: 't1' });
    documentTemplate.findFirst.mockResolvedValue(null);
    await expect(office.duplicate('t2', {})).rejects.toThrow(ResourceNotFoundException);
  });

  it('should update only changed fields, and skip the write when nothing changed', async () => {
    const { office, documentTemplate, audit } = setup();
    documentTemplate.findFirst.mockResolvedValue(row('office-1'));
    await office.update('t1', { nameAr: 'نموذج' });
    expect(documentTemplate.updateMany).not.toHaveBeenCalled();
    await office.update('t1', { category: 'POA', body: '<p>{{today}}</p>' });
    expect(documentTemplate.updateMany).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { category: 'POA' },
    });
    expect(audit.log.mock.calls[0][1]).toMatchObject({
      action: 'UPDATE',
      oldValues: { category: 'NDA' },
      newValues: { category: 'POA' },
    });
  });

  it('should refuse writes to platform templates and delete the office own', async () => {
    const { office, documentTemplate, audit } = setup();
    documentTemplate.findFirst.mockResolvedValue(row(null));
    await expect(office.update('t1', { nameAr: 'x' })).rejects.toThrow(PermissionDeniedException);
    await expect(office.remove('t1')).rejects.toThrow(PermissionDeniedException);
    documentTemplate.findFirst.mockResolvedValue(row('office-1'));
    await office.remove('t1');
    expect(audit.log.mock.calls[0][1]).toMatchObject({ action: 'DELETE', newValues: null });
    documentTemplate.deleteMany.mockResolvedValue({ count: 0 });
    await expect(office.remove('t1')).rejects.toThrow(ResourceNotFoundException);
  });

  it('should read a template with its body', async () => {
    const { office, documentTemplate } = setup();
    documentTemplate.findFirst.mockResolvedValue(row(null));
    expect(await office.get('t1')).toMatchObject({ body: '<p>{{today}}</p>', isPlatform: true });
  });

  it('should fail loudly without an office in the request context', async () => {
    const { office } = setup(null);
    await expect(office.create(input)).rejects.toThrow('No office in the request context');
  });
});

describe('PlatformTemplatesService', () => {
  it('should list, read and create platform templates, audited', async () => {
    const { platform, documentTemplate, platformAudit } = setup();
    await platform.list({ page: 1, limit: 50 });
    expect(documentTemplate.findMany.mock.calls[0][0].where).toEqual({ officeId: null });
    documentTemplate.findFirst.mockResolvedValue(row(null));
    expect((await platform.get('t1')).isPlatform).toBe(true);
    documentTemplate.create.mockResolvedValue(row(null));
    await platform.create(input, 'admin-1', CLIENT);
    expect(platformAudit.log.mock.calls[0][0]).toMatchObject({
      adminId: 'admin-1',
      action: 'TEMPLATE_CREATED',
      newValues: { bodyLength: 8 },
    });
  });

  it('should update and delete platform templates only', async () => {
    const { platform, documentTemplate, platformAudit } = setup();
    documentTemplate.findFirst.mockResolvedValue(row(null));
    documentTemplate.update.mockResolvedValue(row(null, { nameAr: 'جديد' }));
    expect((await platform.update('t1', { nameAr: 'جديد' }, 'a', CLIENT)).nameAr).toBe('جديد');
    expect(await platform.update('t1', { nameAr: 'نموذج' }, 'a', CLIENT)).toMatchObject({
      nameAr: 'نموذج',
    });
    expect(documentTemplate.update).toHaveBeenCalledTimes(1);
    await platform.update('t1', { body: '<p>{{today}}</p>' }, 'a', CLIENT);
    await platform.remove('t1', 'a', CLIENT);
    expect(platformAudit.log.mock.calls.map(([entry]) => entry.action)).toEqual([
      'TEMPLATE_UPDATED',
      'TEMPLATE_DELETED',
    ]);
    documentTemplate.findFirst.mockResolvedValue(null);
    await expect(platform.remove('t2', 'a', CLIENT)).rejects.toThrow(ResourceNotFoundException);
  });
});
