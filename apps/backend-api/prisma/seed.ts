import { PrismaPg } from '@prisma/adapter-pg';

import { seedCourtProcesses } from './court-processes.seed';
import { COURTS, seedCourts } from './courts.seed';
import { PrismaClient } from '../src/generated/prisma/client';
import type { Prisma } from '../src/generated/prisma/client';

type PlanSeed = Omit<Prisma.PlanCreateInput, 'subscriptions'>;

/** The Phase 2 AI features (D-297): every paid plan includes them; Free gets none (owner, MVP-187, 2026-12-25). */
const PHASE_2_AI = {
  contractAnalysis: true,
  evidence: true,
  caseQa: true,
  transcription: true,
} as const;

/**
 * Phase 2 AI quotas a month (D-297): the owner set the middle tier (PS Professional, Global Small Firm) at about 20
 * contract analyses, 200 case questions and 120 transcription minutes; the other tiers scale from it (half, twice, four
 * times) until usage data says otherwise.
 */
const aiQuotas = (scale: number) => ({
  contractAnalysesMonthly: 20 * scale,
  caseQuestionsMonthly: 200 * scale,
  transcriptionMinutesMonthly: 120 * scale,
});

/**
 * Reference plans (D-005, D-006; product.md#pricing). Prices in USD. Storage quotas and the global AI quotas are not
 * in the specs: provisional values, editable in the admin panel — the seed never overwrites an existing plan.
 */
export const PLANS: readonly PlanSeed[] = [
  {
    code: 'PS_FREE',
    name: 'Free',
    market: 'PALESTINE',
    priceMonthly: '0',
    currency: 'USD',
    maxUsers: 5,
    aiQuotaMonthly: 5,
    storageQuotaMb: 2_048,
    trialDays: 180,
    // No Phase 2 AI feature on Free (D-297): the flags default to off and the quotas to 0.
    sortOrder: 10,
  },
  {
    code: 'PS_STARTER',
    name: 'Starter',
    market: 'PALESTINE',
    priceMonthly: '29',
    currency: 'USD',
    maxUsers: 5,
    aiQuotaMonthly: 50,
    storageQuotaMb: 10_240,
    ...aiQuotas(0.5),
    features: PHASE_2_AI,
    sortOrder: 20,
  },
  {
    code: 'PS_PROFESSIONAL',
    name: 'Professional',
    market: 'PALESTINE',
    priceMonthly: '69',
    currency: 'USD',
    maxUsers: 10,
    aiQuotaMonthly: null,
    storageQuotaMb: 51_200,
    ...aiQuotas(1),
    features: PHASE_2_AI,
    sortOrder: 30,
  },
  {
    code: 'PS_ENTERPRISE',
    name: 'Enterprise',
    market: 'PALESTINE',
    priceMonthly: '129',
    currency: 'USD',
    maxUsers: null,
    aiQuotaMonthly: null,
    storageQuotaMb: 204_800,
    ...aiQuotas(2),
    features: PHASE_2_AI,
    sortOrder: 40,
  },
  {
    code: 'GLOBAL_SOLO',
    name: 'Solo',
    market: 'GLOBAL',
    priceMonthly: '49',
    currency: 'USD',
    maxUsers: 1,
    aiQuotaMonthly: 50,
    storageQuotaMb: 10_240,
    trialDays: 30,
    ...aiQuotas(0.5),
    features: PHASE_2_AI,
    sortOrder: 110,
  },
  {
    code: 'GLOBAL_SMALL_FIRM',
    name: 'Small Firm',
    market: 'GLOBAL',
    priceMonthly: '99',
    currency: 'USD',
    maxUsers: 3,
    aiQuotaMonthly: 150,
    storageQuotaMb: 25_600,
    trialDays: 30,
    ...aiQuotas(1),
    features: PHASE_2_AI,
    sortOrder: 120,
  },
  {
    code: 'GLOBAL_PROFESSIONAL',
    name: 'Professional',
    market: 'GLOBAL',
    priceMonthly: '199',
    currency: 'USD',
    maxUsers: 10,
    aiQuotaMonthly: null,
    storageQuotaMb: 102_400,
    trialDays: 30,
    ...aiQuotas(2),
    features: PHASE_2_AI,
    sortOrder: 130,
  },
  // Custom-priced: the admin panel records the negotiated price on the subscription.
  {
    code: 'GLOBAL_ENTERPRISE',
    name: 'Enterprise',
    market: 'GLOBAL',
    priceMonthly: '0',
    currency: 'USD',
    maxUsers: null,
    aiQuotaMonthly: null,
    storageQuotaMb: 512_000,
    ...aiQuotas(4),
    features: { customPricing: true, ...PHASE_2_AI },
    sortOrder: 140,
  },
];

/** Idempotent: creates missing plans by code and leaves existing ones untouched (the admin panel owns edits). */
export async function seedPlans(prisma: PrismaClient): Promise<void> {
  for (const plan of PLANS) {
    await prisma.plan.upsert({ where: { code: plan.code }, create: plan, update: {} });
  }
}

export function createSeedClient(): PrismaClient {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('DATABASE_URL is not set (copy .env.example to .env)');
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

/**
 * Plans always; the platform courts only for development and demo databases (D-266: in production the platform admin
 * manages courts, so the migrate image passes `courts: false` and never overwrites their edits). Court processes always:
 * only the missing ones are inserted, so the platform admin's edits stay (D-273).
 */
export async function main({ courts = true }: { courts?: boolean } = {}): Promise<void> {
  const prisma = createSeedClient();
  try {
    await seedPlans(prisma);
    console.info(`Seeded ${PLANS.length} plans`);
    console.info(`Seeded ${await seedCourtProcesses(prisma)} new platform court processes`);
    if (courts) {
      await seedCourts(prisma);
      console.info(`Seeded ${COURTS.length} platform courts`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
