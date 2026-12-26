import {
  AI_FEATURE_FLAGS,
  OfficeSubscriptionSchema,
  PLAN_FEATURE_DEFAULTS,
  PLAN_FEATURES,
} from './subscription.contract.js';

describe('subscription contract (D-122)', () => {
  it('should read a subscription without limits for a member and refuse a negative count', () => {
    const subscription = {
      plan: { code: 'PS_FREE', name: 'Palestine Free' },
      status: 'TRIALING',
      readOnly: false,
      deletionScheduledFor: null,
      periodEnd: '2027-04-01T00:00:00.000Z',
      trialEndsAt: '2027-04-01T00:00:00.000Z',
      limits: null,
      features: {
        ai: true,
        clientPortal: true,
        googleVisionOcr: false,
        contractAnalysis: false,
        evidence: false,
        caseQa: false,
        transcription: false,
      },
      usage: null,
    };
    expect(OfficeSubscriptionSchema.parse(subscription)).toEqual(subscription);
    expect(
      OfficeSubscriptionSchema.safeParse({
        ...subscription,
        limits: {
          users: -1,
          storageMb: 0,
          aiMonthly: null,
          contractAnalysesMonthly: null,
          caseQuestionsMonthly: null,
          transcriptionMinutesMonthly: null,
        },
      }).success,
    ).toBe(false);
    expect(PLAN_FEATURES).toEqual(Object.keys(subscription.features));
  });

  it('should gate every Phase 2 AI feature by a plan flag that is off unless a plan sets it (D-296)', () => {
    expect(AI_FEATURE_FLAGS).toEqual({
      CONTRACT_ANALYSIS: 'contractAnalysis',
      EVIDENCE: 'evidence',
      CASE_QA: 'caseQa',
      TRANSCRIPTION: 'transcription',
    });
    for (const flag of Object.values(AI_FEATURE_FLAGS)) {
      expect(PLAN_FEATURES).toContain(flag);
      expect(PLAN_FEATURE_DEFAULTS[flag]).toBe(false);
    }
  });
});
