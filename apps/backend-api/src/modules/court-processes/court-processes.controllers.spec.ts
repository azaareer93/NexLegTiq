import { CourtProcessesController, FileProcessController } from './court-processes.controller';
import { PlatformCourtProcessesController } from './platform-court-processes.controller';

const req = (id?: string) =>
  ({ platformAdminId: id, ip: '1.2.3.4', get: () => undefined }) as never;

describe('court process controllers (D-273)', () => {
  it('should pass the library calls to the service', async () => {
    const service = {
      list: jest.fn().mockResolvedValue(['p']),
      get: jest.fn().mockResolvedValue('one'),
      copy: jest.fn().mockResolvedValue('copy'),
      update: jest.fn().mockResolvedValue('updated'),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const c = new CourtProcessesController(service as never);
    await expect(c.list({})).resolves.toEqual(['p']);
    await expect(c.get('p1')).resolves.toBe('one');
    await expect(c.copy('p1')).resolves.toBe('copy');
    await expect(c.update('p1', { nameEn: 'X' })).resolves.toBe('updated');
    await expect(c.remove('p1')).resolves.toBeUndefined();
    expect(service.update).toHaveBeenCalledWith('p1', { nameEn: 'X' });
  });

  it("should pass a file's tracker calls to the service", async () => {
    const service = {
      get: jest.fn().mockResolvedValue('process'),
      start: jest.fn().mockResolvedValue('started'),
      complete: jest.fn().mockResolvedValue('done'),
      undo: jest.fn().mockResolvedValue('undone'),
    };
    const c = new FileProcessController(service as never);
    await expect(c.get('f1')).resolves.toBe('process');
    await expect(c.start('f1', { processId: 'p1' })).resolves.toBe('started');
    await expect(c.complete('f1', 's1', { note: 'n' })).resolves.toBe('done');
    await expect(c.undo('f1', 's1')).resolves.toBe('undone');
    expect(service.start).toHaveBeenCalledWith('f1', { processId: 'p1' });
    expect(service.complete).toHaveBeenCalledWith('f1', 's1', { note: 'n' });
  });

  it('should pass the admin calls with the admin and the request id', async () => {
    const service = {
      list: jest.fn().mockResolvedValue(['p']),
      create: jest.fn().mockResolvedValue('created'),
      update: jest.fn().mockResolvedValue('updated'),
    };
    const cls = { isActive: jest.fn().mockReturnValue(true), getId: () => 'req-1' };
    const c = new PlatformCourtProcessesController(service as never, cls as never);
    await expect(c.list({ jurisdiction: 'PALESTINE' })).resolves.toEqual(['p']);
    await expect(c.create({ nameEn: 'A' } as never, req('a1'))).resolves.toBe('created');
    await expect(c.update('p1', { isActive: false }, req('a1'))).resolves.toBe('updated');
    expect(service.create).toHaveBeenCalledWith(
      { nameEn: 'A' },
      'a1',
      expect.objectContaining({ requestId: 'req-1' }),
    );
    cls.isActive.mockReturnValue(false);
    await c.update('p1', { isActive: true }, req('a1'));
    expect(service.update).toHaveBeenLastCalledWith(
      'p1',
      { isActive: true },
      'a1',
      expect.objectContaining({ requestId: null }),
    );
    expect(() => c.update('p1', { isActive: false }, req())).toThrow('AdminAuthGuard did not run');
  });
});
