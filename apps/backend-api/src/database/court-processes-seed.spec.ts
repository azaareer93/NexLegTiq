import { CreateCourtProcessSchema } from '@nexlegtiq/shared-contracts';

import { COURT_PROCESSES, sourceNote } from '../../prisma/court-processes.seed';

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

  it('should seed Jordan and Egypt as drafts that name their source (D-293)', () => {
    expect(DRAFTS.filter(({ isDraft, source }) => !isDraft || !source)).toEqual([]);
    const note = sourceNote({ en: 'the law', ar: 'القانون' });
    expect(note).toContain('Source: the law');
    expect(note).toContain('indicative');
    expect(note).toContain('استرشادية');
  });
});
