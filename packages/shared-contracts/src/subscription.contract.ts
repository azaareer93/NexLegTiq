import { SUBSCRIPTION_STATUSES } from '@nexlegtiq/shared-types';
import { z } from 'zod';

/** Feature flags a plan can carry in `Plan.features` (D-005: gating reads flags, never plan codes). */
export const PLAN_FEATURES = [
  'ai',
  'clientPortal',
  'googleVisionOcr',
  'contractAnalysis',
  'evidence',
  'caseQa',
  'transcription',
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

/**
 * A flag a plan's `features` does not set (D-122). AI and the client portal are MVP features of every plan (D-002); the
 * paid Google Vision OCR fallback and the Phase 2 AI features (D-297) must be switched on per plan. Shared so the admin
 * form shows what a plan really grants.
 */
export const PLAN_FEATURE_DEFAULTS: Readonly<Record<PlanFeature, boolean>> = {
  ai: true,
  clientPortal: true,
  googleVisionOcr: false,
  contractAnalysis: false,
  evidence: false,
  caseQa: false,
  transcription: false,
};

/**
 * The Phase 2 AI features (usage feature name → the plan flag that includes it, D-297). Each also needs the plan's `ai`
 * flag; a feature not listed here (summaries, research) needs only `ai`.
 */
export const AI_FEATURE_FLAGS = {
  CONTRACT_ANALYSIS: 'contractAnalysis',
  EVIDENCE: 'evidence',
  CASE_QA: 'caseQa',
  TRANSCRIPTION: 'transcription',
} as const satisfies Record<string, PlanFeature>;
export type GatedAiFeature = keyof typeof AI_FEATURE_FLAGS;

const count = z.number().int().nonnegative();

/**
 * `GET /offices/me/subscription` (D-122). `status` is the effective one: a trial or period that has ended reads
 * `EXPIRED` even before anyone updates the row, and then `readOnly` is true (writes get 403 AUTH-104). A `null` limit
 * is unlimited.
 */
export const OfficeSubscriptionSchema = z.object({
  /** `null` only for an office without any subscription (never after signup). */
  plan: z.object({ code: z.string(), name: z.string() }).nullable(),
  status: z.enum(SUBSCRIPTION_STATUSES),
  readOnly: z.boolean(),
  /** Set while the office's deletion is scheduled (D-251): read-only too, writes get 403 AUTH-105. */
  deletionScheduledFor: z.iso.datetime().nullable(),
  periodEnd: z.iso.datetime().nullable(),
  trialEndsAt: z.iso.datetime().nullable(),
  /** Limits and usage only for `manage:subscription` holders; `null` for everyone else. */
  /**
   * `aiMonthly` counts the AI operations without a quota of their own; contract analyses and case questions have their
   * own monthly quotas, transcription its minutes (D-297).
   */
  limits: z
    .object({
      users: count.nullable(),
      storageMb: count,
      aiMonthly: count.nullable(),
      contractAnalysesMonthly: count.nullable(),
      caseQuestionsMonthly: count.nullable(),
      transcriptionMinutesMonthly: count.nullable(),
    })
    .nullable(),
  features: z.object({
    ai: z.boolean(),
    clientPortal: z.boolean(),
    googleVisionOcr: z.boolean(),
    contractAnalysis: z.boolean(),
    evidence: z.boolean(),
    caseQa: z.boolean(),
    transcription: z.boolean(),
  }),
  /** `aiResetsAt`: when the AI counts start again — the office's next month, in its time zone (D-144). */
  usage: z
    .object({
      users: count,
      storageMb: count,
      aiThisMonth: count,
      contractAnalysesThisMonth: count,
      caseQuestionsThisMonth: count,
      /** Whole minutes of audio transcribed this month (D-298), against `transcriptionMinutesMonthly`. */
      transcriptionMinutesThisMonth: count,
      aiResetsAt: z.iso.datetime(),
    })
    .nullable(),
});
export type OfficeSubscription = z.infer<typeof OfficeSubscriptionSchema>;
