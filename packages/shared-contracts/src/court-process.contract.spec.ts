import {
  CompleteProcessStepSchema,
  CreateCourtProcessSchema,
  StartFileProcessSchema,
  UpdateCourtProcessSchema,
} from './court-process.contract.js';

const STEP_ID = '01938d40-0000-7000-8000-0000000000a1';
const step = (id?: string) => ({ id, nameAr: 'تبليغ', nameEn: 'Service', typicalDurationDays: 7 });

describe('court process contracts (D-273)', () => {
  it('should default a new process to active and any file type', () => {
    const parsed = CreateCourtProcessSchema.parse({
      jurisdiction: 'PALESTINE',
      courtType: 'CIVIL',
      nameAr: 'دعوى حقوقية',
      nameEn: 'Civil claim',
      steps: [step()],
    });
    expect(parsed).toMatchObject({ fileType: null, isActive: true });
  });

  it('should refuse duplicate step ids but take steps without ids', () => {
    expect(UpdateCourtProcessSchema.safeParse({ steps: [step(), step()] }).success).toBe(true);
    const duplicate = UpdateCourtProcessSchema.safeParse({ steps: [step(STEP_ID), step(STEP_ID)] });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error?.issues[0]?.message).toBe('validation.duplicate');
  });

  it('should refuse an empty update and an empty step list', () => {
    expect(UpdateCourtProcessSchema.safeParse({}).success).toBe(false);
    expect(UpdateCourtProcessSchema.safeParse({ steps: [] }).success).toBe(false);
    expect(UpdateCourtProcessSchema.safeParse({ isActive: false }).success).toBe(true);
  });

  it('should take an optional start and completion date', () => {
    expect(StartFileProcessSchema.parse({ processId: STEP_ID }).startedOn).toBeUndefined();
    expect(
      StartFileProcessSchema.safeParse({ processId: STEP_ID, startedOn: '2026-13-01' }).success,
    ).toBe(false);
    expect(
      CompleteProcessStepSchema.parse({ completedOn: '2026-12-01', note: 'Served' }).note,
    ).toBe('Served');
  });
});
