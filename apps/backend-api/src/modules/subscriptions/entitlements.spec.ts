import { resolveEntitlements } from './entitlements';
import type { SubscriptionRow } from './entitlements';

const NOW = new Date('2026-10-19T12:00:00Z');
const BEFORE = new Date('2026-10-19T11:59:59Z');
const AFTER = new Date('2026-10-20T00:00:00Z');

const plan = (features: unknown = {}): SubscriptionRow['plan'] => ({
  code: 'PS_FREE',
  name: 'Free',
  maxUsers: 5,
  aiQuotaMonthly: 5,
  ocrPagesMonthly: 0,
  contractAnalysesMonthly: 0,
  caseQuestionsMonthly: 0,
  transcriptionMinutesMonthly: 0,
  storageQuotaMb: 2048,
  features,
});
const row = (overrides: Partial<SubscriptionRow> = {}): SubscriptionRow => ({
  status: 'TRIALING',
  currentPeriodEnd: AFTER,
  trialEndsAt: AFTER,
  plan: plan(),
  ...overrides,
});

describe('resolveEntitlements (D-122)', () => {
  it('should give a running trial full access with the plan limits and default flags', () => {
    const e = resolveEntitlements([row()], NOW);
    expect(e).toMatchObject({
      plan: { code: 'PS_FREE', name: 'Free' },
      status: 'TRIALING',
      readOnly: false,
      maxUsers: 5,
      storageQuotaMb: 2048,
      aiQuotaMonthly: 5,
      features: { ai: true, clientPortal: true, googleVisionOcr: false },
    });
  });

  it.each([
    ['a trial whose trial end passed', row({ trialEndsAt: BEFORE })],
    [
      'a trial without trial end whose period ended',
      row({ trialEndsAt: null, currentPeriodEnd: NOW }),
    ],
    ['an active period that ended', row({ status: 'ACTIVE', currentPeriodEnd: BEFORE })],
    ['a cancelled subscription', row({ status: 'CANCELLED' })],
    ['an expired subscription', row({ status: 'EXPIRED' })],
  ])('should make %s read-only', (_name, subscription) => {
    const e = resolveEntitlements([subscription], NOW);
    expect(e.readOnly).toBe(true);
    expect(['EXPIRED', 'CANCELLED']).toContain(e.status);
  });

  it('should end a trial exactly at its end and not a millisecond before', () => {
    expect(resolveEntitlements([row({ trialEndsAt: NOW })], NOW).status).toBe('EXPIRED');
    const later = new Date(NOW.getTime() + 1);
    expect(resolveEntitlements([row({ trialEndsAt: later })], NOW)).toMatchObject({
      status: 'TRIALING',
      readOnly: false,
    });
  });

  it('should keep an active subscription without an end, and a past-due grace period, writable', () => {
    expect(
      resolveEntitlements([row({ status: 'ACTIVE', currentPeriodEnd: null })], NOW).readOnly,
    ).toBe(false);
    expect(
      resolveEntitlements([row({ status: 'PAST_DUE', currentPeriodEnd: BEFORE })], NOW),
    ).toMatchObject({ status: 'PAST_DUE', readOnly: false });
  });

  it('should prefer the live subscription over a newer ended one, else take the newest', () => {
    const ended = row({ status: 'EXPIRED', plan: { ...plan(), code: 'OLD' } });
    const live = row({ status: 'ACTIVE', currentPeriodEnd: null });
    expect(resolveEntitlements([ended, live], NOW)).toMatchObject({
      status: 'ACTIVE',
      readOnly: false,
    });
    expect(resolveEntitlements([ended, row({ status: 'CANCELLED' })], NOW).plan?.code).toBe('OLD');
  });

  it('should read only boolean flags from the plan and ignore unknown keys', () => {
    const e = resolveEntitlements(
      [
        row({
          plan: plan({
            ai: false,
            googleVisionOcr: true,
            clientPortal: 'yes',
            customPricing: true,
          }),
        }),
      ],
      NOW,
    );
    expect(e.features).toEqual({
      ai: false,
      clientPortal: true,
      googleVisionOcr: true,
      contractAnalysis: false,
      evidence: false,
      caseQa: false,
      transcription: false,
    });
    expect(resolveEntitlements([row({ plan: plan(null) })], NOW).features.ai).toBe(true);
  });

  it('should leave the Phase 2 AI features off unless the plan sets them, and carry their quotas (D-297)', () => {
    expect(resolveEntitlements([row()], NOW)).toMatchObject({
      contractAnalysesMonthly: 0,
      caseQuestionsMonthly: 0,
      transcriptionMinutesMonthly: 0,
      features: { contractAnalysis: false, evidence: false, caseQa: false, transcription: false },
    });
    const paid = plan({
      contractAnalysis: true,
      evidence: true,
      caseQa: true,
      transcription: true,
    });
    const e = resolveEntitlements(
      [
        row({
          plan: {
            ...paid,
            contractAnalysesMonthly: 20,
            caseQuestionsMonthly: null,
            transcriptionMinutesMonthly: 120,
          },
        }),
      ],
      NOW,
    );
    expect(e).toMatchObject({
      contractAnalysesMonthly: 20,
      caseQuestionsMonthly: null,
      transcriptionMinutesMonthly: 120,
      features: { contractAnalysis: true, evidence: true, caseQa: true, transcription: true },
    });
  });

  it('should leave an office without any subscription read-only with nothing', () => {
    expect(resolveEntitlements([], NOW)).toMatchObject({
      plan: null,
      readOnly: true,
      maxUsers: 0,
      contractAnalysesMonthly: 0,
      features: {
        ai: false,
        clientPortal: false,
        googleVisionOcr: false,
        contractAnalysis: false,
        evidence: false,
        caseQa: false,
        transcription: false,
      },
    });
  });
});
