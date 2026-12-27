import type { GatedAiFeature, PlanFeature } from '@nexlegtiq/shared-contracts';
import {
  AI_FEATURE_FLAGS,
  PLAN_FEATURE_DEFAULTS,
  PLAN_FEATURES,
} from '@nexlegtiq/shared-contracts';
import type { SubscriptionStatus } from '@nexlegtiq/shared-types';

/** What `resolveEntitlements` needs of a subscription row and its plan. */
export interface SubscriptionRow {
  readonly status: SubscriptionStatus;
  readonly currentPeriodEnd: Date | null;
  readonly trialEndsAt: Date | null;
  readonly plan: {
    readonly code: string;
    readonly name: string;
    readonly maxUsers: number | null;
    readonly aiQuotaMonthly: number | null;
    readonly ocrPagesMonthly: number;
    readonly contractAnalysesMonthly: number | null;
    readonly caseQuestionsMonthly: number | null;
    readonly transcriptionMinutesMonthly: number | null;
    readonly storageQuotaMb: number;
    readonly features: unknown;
  };
}

/**
 * Phase 2 AI features with a monthly quota of their own (D-297): their operations count against it and not against
 * `aiQuotaMonthly`. Evidence suggestions keep counting against `aiQuotaMonthly`; transcription minutes are counted by
 * transcription itself (MVP-196).
 */
export const OWN_AI_QUOTAS = {
  CONTRACT_ANALYSIS: 'contractAnalysesMonthly',
  CASE_QA: 'caseQuestionsMonthly',
} as const satisfies Partial<Record<GatedAiFeature, keyof Entitlements>>;
export type OwnQuotaFeature = keyof typeof OWN_AI_QUOTAS;
export const OWN_QUOTA_FEATURES = Object.keys(OWN_AI_QUOTAS) as readonly OwnQuotaFeature[];

/**
 * Transcription (D-298) is counted in audio minutes against `transcriptionMinutesMonthly`: the billed seconds of its
 * successful AiUsage rows, summed, rounded up to whole minutes.
 */
export const MINUTE_QUOTA_FEATURE = 'TRANSCRIPTION' as const satisfies GatedAiFeature;

/** Features counted against a quota of their own, never against the shared `aiQuotaMonthly` (D-297, D-298). */
export const SEPARATELY_COUNTED_FEATURES: readonly string[] = [
  ...OWN_QUOTA_FEATURES,
  MINUTE_QUOTA_FEATURE,
];

/** The usage feature, if it has a quota of its own (D-297). */
export function ownQuotaFeature(feature: string | undefined): OwnQuotaFeature | undefined {
  return feature !== undefined && Object.hasOwn(OWN_AI_QUOTAS, feature)
    ? (feature as OwnQuotaFeature)
    : undefined;
}

/** The plan flag a usage feature needs besides `ai`, if any (D-297). */
export function aiFeatureFlag(feature: string | undefined): PlanFeature | undefined {
  return feature !== undefined && Object.hasOwn(AI_FEATURE_FLAGS, feature)
    ? AI_FEATURE_FLAGS[feature as GatedAiFeature]
    : undefined;
}

/** An office's limits and flags from its subscription + plan (D-005, D-122). A `null` limit is unlimited. */
export interface Entitlements {
  readonly plan: { readonly code: string; readonly name: string } | null;
  /** Effective status: a trial or period that has ended is EXPIRED, whatever the row still says. */
  readonly status: SubscriptionStatus;
  /** GETs only: writes are refused with 403 AUTH-104. */
  readonly readOnly: boolean;
  /** Set while the office's deletion is scheduled (D-251): read-only too, writes refused with 403 AUTH-105. */
  readonly deletionScheduledFor: Date | null;
  readonly periodEnd: Date | null;
  readonly trialEndsAt: Date | null;
  readonly maxUsers: number | null;
  readonly storageQuotaMb: number;
  readonly aiQuotaMonthly: number | null;
  /** Google Vision OCR pages a month (D-142); 0 = none. */
  readonly ocrPagesMonthly: number;
  /** Phase 2 AI quotas a month (D-297): 0 = none, null = unlimited; the matching flag must be on too. */
  readonly contractAnalysesMonthly: number | null;
  readonly caseQuestionsMonthly: number | null;
  readonly transcriptionMinutesMonthly: number | null;
  readonly features: Readonly<Record<PlanFeature, boolean>>;
}

/** A flag a plan's `features` does not set (D-122). */
export const FEATURE_DEFAULTS = PLAN_FEATURE_DEFAULTS;

/** Statuses that keep full access. PAST_DUE is a grace period: the platform admin ends it (EXPIRED or CANCELLED). */
const FULL_ACCESS: ReadonlySet<SubscriptionStatus> = new Set(['TRIALING', 'ACTIVE', 'PAST_DUE']);

/** Without any subscription (never the case after signup) the office is read-only and has nothing. */
const NO_SUBSCRIPTION: Entitlements = {
  plan: null,
  status: 'EXPIRED',
  readOnly: true,
  deletionScheduledFor: null,
  periodEnd: null,
  trialEndsAt: null,
  maxUsers: 0,
  storageQuotaMb: 0,
  aiQuotaMonthly: 0,
  ocrPagesMonthly: 0,
  contractAnalysesMonthly: 0,
  caseQuestionsMonthly: 0,
  transcriptionMinutesMonthly: 0,
  features: Object.fromEntries(PLAN_FEATURES.map((f) => [f, false])) as Record<
    PlanFeature,
    boolean
  >,
};

/**
 * `rows`: the office's subscriptions, newest first. The live one (TRIALING/ACTIVE, at most one — D-079) wins, else the
 * newest, so an ended office still shows its last plan.
 */
export function resolveEntitlements(rows: readonly SubscriptionRow[], now: Date): Entitlements {
  const row = rows.find((r) => r.status === 'TRIALING' || r.status === 'ACTIVE') ?? rows[0];
  if (!row) return NO_SUBSCRIPTION;
  const end =
    row.status === 'TRIALING' ? (row.trialEndsAt ?? row.currentPeriodEnd) : row.currentPeriodEnd;
  const ended =
    (row.status === 'TRIALING' || row.status === 'ACTIVE') && end !== null && end <= now;
  const status = ended ? 'EXPIRED' : row.status;
  return {
    plan: { code: row.plan.code, name: row.plan.name },
    status,
    readOnly: !FULL_ACCESS.has(status),
    deletionScheduledFor: null,
    periodEnd: row.currentPeriodEnd,
    trialEndsAt: row.trialEndsAt,
    maxUsers: row.plan.maxUsers,
    storageQuotaMb: row.plan.storageQuotaMb,
    aiQuotaMonthly: row.plan.aiQuotaMonthly,
    ocrPagesMonthly: row.plan.ocrPagesMonthly,
    contractAnalysesMonthly: row.plan.contractAnalysesMonthly,
    caseQuestionsMonthly: row.plan.caseQuestionsMonthly,
    transcriptionMinutesMonthly: row.plan.transcriptionMinutesMonthly,
    features: featuresOf(row.plan.features),
  };
}

/** `Plan.features` is admin-edited JSON: only boolean flags count, unknown keys (e.g. `customPricing`) are ignored. */
function featuresOf(raw: unknown): Record<PlanFeature, boolean> {
  const flags = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(
    PLAN_FEATURES.map((feature) => {
      const value = flags[feature];
      return [feature, typeof value === 'boolean' ? value : FEATURE_DEFAULTS[feature]];
    }),
  ) as Record<PlanFeature, boolean>;
}
