import { GeneratedDocumentsController } from './generated-documents.controller';

describe('GeneratedDocumentsController', () => {
  it('should pass every call to the service, with the request id when there is one', async () => {
    const service = {
      preview: jest.fn().mockResolvedValue('preview'),
      generate: jest.fn().mockResolvedValue('job'),
      get: jest.fn().mockResolvedValue('one'),
    };
    const req = { ip: '1.2.3.4', get: () => undefined } as never;
    const body = { templateId: 't1', overrides: {} };
    for (const active of [true, false]) {
      const cls = { isActive: () => active, getId: () => 'req-1' };
      const c = new GeneratedDocumentsController(service as never, cls as never);
      await expect(c.preview('f1', body)).resolves.toBe('preview');
      await expect(c.generate(req, 'f1', { ...body, format: 'PDF' })).resolves.toBe('job');
      await expect(c.get('f1', 'g1')).resolves.toBe('one');
    }
    expect(service.generate.mock.calls[0]?.[2]).toMatchObject({ requestId: 'req-1' });
    expect(service.generate.mock.calls[1]?.[2]).toMatchObject({ requestId: null });
    expect(service.get).toHaveBeenCalledWith('f1', 'g1');
  });
});
