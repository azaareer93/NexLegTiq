import { DocumentTemplatesController } from './document-templates.controller';
import { PlatformTemplatesController } from './platform-templates.controller';

const service = () => ({
  list: jest.fn().mockResolvedValue('list'),
  get: jest.fn().mockResolvedValue('one'),
  create: jest.fn().mockResolvedValue('created'),
  update: jest.fn().mockResolvedValue('updated'),
  duplicate: jest.fn().mockResolvedValue('copy'),
  remove: jest.fn().mockResolvedValue(undefined),
});
const body = { nameAr: 'ن', category: 'NDA', language: 'AR', body: 'x' } as const;
const req = (id?: string) =>
  ({ platformAdminId: id, ip: '1.2.3.4', get: () => undefined }) as never;

describe('DocumentTemplatesController', () => {
  it('should pass every call to the service', async () => {
    const templates = service();
    const c = new DocumentTemplatesController(templates as never);
    await expect(c.list({ page: 1, limit: 20 })).resolves.toBe('list');
    await expect(c.get('t1')).resolves.toBe('one');
    await expect(c.create(body)).resolves.toBe('created');
    await expect(c.duplicate('t1', {})).resolves.toBe('copy');
    await expect(c.update('t1', { nameAr: 'ن' })).resolves.toBe('updated');
    await c.remove('t1');
    expect(templates.remove).toHaveBeenCalledWith('t1');
  });
});

describe('PlatformTemplatesController', () => {
  it('should pass every call to the service with the admin and the request id when there is one', async () => {
    const templates = service();
    for (const active of [true, false]) {
      const cls = { isActive: () => active, getId: () => 'req-1' };
      const c = new PlatformTemplatesController(templates as never, cls as never);
      await expect(c.list({ page: 1, limit: 20 })).resolves.toBe('list');
      await expect(c.get('t1')).resolves.toBe('one');
      await expect(c.create(body, req('a1'))).resolves.toBe('created');
      await expect(c.update('t1', { nameAr: 'ن' }, req('a1'))).resolves.toBe('updated');
      await c.remove('t1', req('a1'));
    }
    expect(templates.create.mock.calls[0]?.[2]).toMatchObject({ requestId: 'req-1' });
    expect(templates.create.mock.calls[1]?.[2]).toMatchObject({ requestId: null });
  });

  it('should fail loudly when the admin guard did not run', () => {
    const c = new PlatformTemplatesController(service() as never, {} as never);
    expect(() => c.remove('t1', req())).toThrow('AdminAuthGuard did not run');
  });
});
