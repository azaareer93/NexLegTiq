import { permissionsFor } from '@nexlegtiq/shared-types';
import type { ClsService } from 'nestjs-cls';

import { SimilarCasesController } from './similar-cases.controller';
import { SimilarCasesRepository } from './similar-cases.repository';
import { SimilarCasesService } from './similar-cases.service';
import type { RequestContext } from '../../common/context/request-context';
import type { PrismaService } from '../../database/prisma.service';
import type { AiAccess } from '../ai/ai-access';
import type { AiExecutor } from '../ai/ai-executor';
import type { CaseAccessService } from '../legal-files/case-access.service';

const FILE = '01920000-0000-7000-8000-000000000001';
const row = (id: string, closingDate: Date | null = null) => ({
  id,
  fileNumber: id,
  title: id,
  fileType: 'LITIGATION',
  type: { nameAr: 'تقاضٍ', nameEn: 'Litigation' },
  status: 'OPEN',
  isConfidential: false,
  closingDate,
});

function build({
  model = 'm' as string | null,
  context = {
    officeId: 'o',
    userId: 'u',
    role: 'LAWYER',
    permissions: permissionsFor('LAWYER'),
  } as Record<string, unknown>,
} = {}) {
  const db = {
    $queryRaw: jest.fn().mockResolvedValue([
      { id: 'a', score: 1.0000000002 },
      { id: 'gone', score: 0.8 },
      { id: 'b', score: -0.2 },
    ]),
    legalFile: {
      findMany: jest.fn().mockResolvedValue([row('b'), row('a', new Date('2026-05-01'))]),
    },
  };
  const access = { assertOfficeAllows: jest.fn() };
  const files = {
    assertFileAccess: jest.fn(),
    visibleWhere: jest.fn().mockReturnValue({ deletedAt: null }),
  };
  const service = new SimilarCasesService(
    access as unknown as AiAccess,
    { embeddingModel: model } as AiExecutor,
    files as unknown as CaseAccessService,
    new SimilarCasesRepository({ db } as unknown as PrismaService),
    { get: (key: string) => context[key] } as unknown as ClsService<RequestContext>,
  );
  return { service, db, access, files };
}

describe('SimilarCasesService (D-289)', () => {
  it('should keep the ranking, drop what the access re-check hides and clamp the score', async () => {
    const { service, db, files } = build();
    const found = await new SimilarCasesController(service).list(FILE, { limit: 5 });
    expect(files.assertFileAccess).toHaveBeenCalledWith(FILE, 'read');
    expect(found.map(({ id, score, closingDate }) => ({ id, score, closingDate }))).toEqual([
      { id: 'a', score: 1, closingDate: '2026-05-01' },
      { id: 'b', score: 0, closingDate: null },
    ]);
    expect(db.legalFile.findMany.mock.calls[0]?.[0].where).toEqual({
      AND: [{ id: { in: ['a', 'gone', 'b'] } }, { deletedAt: null }],
    });
  });

  it('should be empty, after the access checks, when the deployment has no embeddings', async () => {
    const { service, db, access, files } = build({ model: null });
    await expect(service.list(FILE, { limit: 5 })).resolves.toEqual([]);
    expect(access.assertOfficeAllows).toHaveBeenCalled();
    expect(files.assertFileAccess).toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it('should fail loudly without an office caller', async () => {
    await expect(build({ context: {} }).service.list(FILE, { limit: 5 })).rejects.toThrow(
      'No office caller',
    );
  });
});
