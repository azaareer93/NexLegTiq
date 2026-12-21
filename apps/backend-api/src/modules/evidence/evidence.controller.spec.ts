import type { EvidenceSuggestionsService } from './evidence-suggestions.service';
import { EvidenceSuggestionsController, FileClaimsController } from './evidence.controller';
import type { FileClaimsService } from './file-claims.service';

describe('evidence controllers (D-281)', () => {
  it('should hand claims to their service', async () => {
    const claims = { list: jest.fn(), create: jest.fn(), update: jest.fn(), remove: jest.fn() };
    const controller = new FileClaimsController(claims as unknown as FileClaimsService);
    const body = { kind: 'CLAIM' as const, text: 'x' };
    await controller.list('f1');
    await controller.create('f1', body);
    await controller.update('f1', 'c1', { text: 'y' });
    await controller.remove('f1', 'c1');
    expect(claims.list).toHaveBeenCalledWith('f1');
    expect(claims.create).toHaveBeenCalledWith('f1', body);
    expect(claims.update).toHaveBeenCalledWith('f1', 'c1', { text: 'y' });
    expect(claims.remove).toHaveBeenCalledWith('f1', 'c1');
  });

  it('should hand suggestions to their service', async () => {
    const suggestions = { request: jest.fn(), list: jest.fn(), decide: jest.fn() };
    const controller = new EvidenceSuggestionsController(
      suggestions as unknown as EvidenceSuggestionsService,
    );
    await controller.create('f1', { language: 'AR' });
    await controller.list('f1');
    await controller.decide('f1', 's1', { status: 'REJECTED' });
    expect(suggestions.request).toHaveBeenCalledWith('f1', { language: 'AR' });
    expect(suggestions.list).toHaveBeenCalledWith('f1');
    expect(suggestions.decide).toHaveBeenCalledWith('f1', 's1', { status: 'REJECTED' });
  });
});
