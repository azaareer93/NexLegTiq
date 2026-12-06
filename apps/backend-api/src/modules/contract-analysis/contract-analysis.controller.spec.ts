import type { Response } from 'express';

import { ContractAnalysisController } from './contract-analysis.controller';
import type { ContractAnalysisService } from './contract-analysis.service';

const DOC = '01920000-0000-7000-8000-000000000001';

describe('ContractAnalysisController (D-274)', () => {
  it('should answer with the status the service chose', async () => {
    const analyses = {
      request: jest
        .fn()
        .mockResolvedValueOnce({ status: 202, accepted: { jobId: 'j1', status: 'QUEUED' } })
        .mockResolvedValueOnce({ status: 200, analysis: { id: 'a1' } }),
      latest: jest.fn().mockResolvedValue([]),
    };
    const controller = new ContractAnalysisController(
      analyses as unknown as ContractAnalysisService,
    );
    const res = { status: jest.fn() } as unknown as Response;
    await expect(controller.create(DOC, { language: 'AR' }, res)).resolves.toEqual({
      jobId: 'j1',
      status: 'QUEUED',
    });
    expect(res.status).toHaveBeenLastCalledWith(202);
    await expect(controller.create(DOC, { language: 'AR' }, res)).resolves.toEqual({ id: 'a1' });
    expect(res.status).toHaveBeenLastCalledWith(200);
    await expect(controller.list(DOC)).resolves.toEqual([]);
    expect(analyses.latest).toHaveBeenCalledWith(DOC);
  });
});
