import { CreateCourtProcessSchema } from '@nexlegtiq/shared-contracts';

import { COURT_PROCESSES, seedCourtProcesses, sourceNote } from '../../prisma/court-processes.seed';
import type { PrismaClient } from '../generated/prisma/client';

const DRAFTS = COURT_PROCESSES.filter((process) => process.jurisdiction !== 'PALESTINE');

describe('COURT_PROCESSES seed', () => {
  it('should key every process once and pass the API contract', () => {
    expect(new Set(COURT_PROCESSES.map(({ id }) => id)).size).toBe(COURT_PROCESSES.length);
    for (const { jurisdiction, courtType, nameAr, nameEn, steps, source } of COURT_PROCESSES) {
      const body = {
        jurisdiction,
        courtType,
        nameAr,
        nameEn,
        steps: steps.map(([stepEn, stepAr, typicalDurationDays]) => ({
          nameEn: stepEn,
          nameAr: stepAr,
          description: source ? sourceNote(source) : null,
          typicalDurationDays,
        })),
      };
      expect(CreateCourtProcessSchema.safeParse(body).error).toBeUndefined();
    }
  });

  it.each([
    ['JORDAN', ['APPEAL', 'CASSATION', 'FIRST_INSTANCE', 'FIRST_INSTANCE', 'MAGISTRATE']],
    ['EGYPT', ['APPEAL', 'CASSATION', 'COMMERCIAL', 'FIRST_INSTANCE', 'LABOR']],
  ])('should cover civil, appeal, cassation, labour and commercial in %s', (country, types) => {
    const rows = DRAFTS.filter(({ jurisdiction }) => jurisdiction === country);
    expect(rows.map(({ courtType }) => courtType).sort()).toEqual(types);
  });

  it('should insert drafts inactive with the source on their first step, and nothing that exists', async () => {
    const create = jest.fn().mockResolvedValue({});
    const count = jest.fn().mockResolvedValue(0);
    const prisma = { localCourtProcess: { count, create } } as unknown as PrismaClient;
    expect(await seedCourtProcesses(prisma)).toBe(COURT_PROCESSES.length);
    const rows = create.mock.calls.map(
      ([{ data }]: [
        {
          data: {
            jurisdiction: string;
            isActive: boolean;
            steps: { description: string | null }[];
          };
        },
      ]) => data,
    );
    for (const { jurisdiction, isActive, steps } of rows) {
      const isDraft = jurisdiction !== 'PALESTINE';
      expect(isActive).toBe(!isDraft);
      expect(steps.map(({ description }) => description !== null)).toEqual(
        steps.map((_, index) => isDraft && index === 0),
      );
    }

    create.mockClear();
    count.mockResolvedValue(1);
    expect(await seedCourtProcesses(prisma)).toBe(0);
    expect(create).not.toHaveBeenCalled();
  });

  it('should seed Jordan and Egypt as drafts that name their source (D-293)', () => {
    expect(DRAFTS.filter(({ isDraft, source }) => !isDraft || !source)).toEqual([]);
    const note = sourceNote({ en: 'the law', ar: 'القانون' });
    expect(note).toContain('Source: the law');
    expect(note).toContain('indicative');
    expect(note).toContain('استرشادية');
  });
});
