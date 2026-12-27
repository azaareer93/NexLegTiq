import { Injectable } from '@nestjs/common';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { DEFAULT_TIME_ZONE } from '@nexlegtiq/shared-utils';

import { MINUTE_QUOTA_FEATURE, SEPARATELY_COUNTED_FEATURES } from './entitlements';
import type { OwnQuotaFeature, SubscriptionRow } from './entitlements';
import { PrismaService } from '../../database/prisma.service';

const ROW = {
  status: true,
  currentPeriodEnd: true,
  trialEndsAt: true,
  plan: {
    select: {
      code: true,
      name: true,
      maxUsers: true,
      aiQuotaMonthly: true,
      ocrPagesMonthly: true,
      contractAnalysesMonthly: true,
      caseQuestionsMonthly: true,
      transcriptionMinutesMonthly: true,
      storageQuotaMb: true,
      features: true,
    },
  },
} as const;

/** Data access for entitlements (D-122). */
@Injectable()
export class SubscriptionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The office's live subscription (TRIALING/ACTIVE, at most one, D-079), else its newest — as a list for
   * `resolveEntitlements` (empty without any subscription).
   */
  async subscriptionOf(officeId: OfficeId): Promise<SubscriptionRow[]> {
    // unscoped: guards run before TenantInterceptor sets the office; the office id comes from the verified token.
    const raw = this.prisma.unscoped();
    const live = await raw.subscription.findFirst({
      where: { officeId, status: { in: ['TRIALING', 'ACTIVE'] } },
      select: ROW,
    });
    if (live) return [live];
    const newest = await raw.subscription.findFirst({
      where: { officeId },
      orderBy: [{ currentPeriodStart: 'desc' }, { id: 'desc' }],
      select: ROW,
    });
    return newest ? [newest] : [];
  }

  /** When the office's scheduled deletion runs (D-251), null when none is. */
  async deletionScheduledFor(officeId: OfficeId): Promise<Date | null> {
    // unscoped: as subscriptionOf, read by the guard before the tenant context exists.
    const office = await this.prisma.unscoped().office.findUnique({
      where: { id: officeId },
      select: { deletionScheduledFor: true },
    });
    return office?.deletionScheduledFor ?? null;
  }

  activeUsers(): Promise<number> {
    return this.prisma.db.user.count({ where: { isActive: true } });
  }

  /** Successful AI operations of the office since `monthStart`; cache hits are free (D-130, D-144). */
  /**
   * With `feature`, only that feature's operations (its own quota, D-297); without, every operation but those of the
   * features with a quota of their own.
   */
  aiCallsSince(monthStart: Date, feature?: OwnQuotaFeature): Promise<number> {
    return this.prisma.db.aiUsage.count({
      where: {
        // A map step (`partial`) is part of a request whose final call is counted (D-148).
        cached: false,
        succeeded: true,
        partial: false,
        createdAt: { gte: monthStart },
        feature: feature ?? { notIn: [...SEPARATELY_COUNTED_FEATURES] },
      },
    });
  }

  /**
   * Audio seconds transcribed since `monthStart` (D-298): the billed seconds of successful transcriptions. A failed one
   * was paid for too (its cost is on its row) but is not counted, as failed AI calls (D-144).
   */
  async transcribedSecondsSince(monthStart: Date): Promise<number> {
    const { _sum } = await this.prisma.db.aiUsage.aggregate({
      where: {
        feature: MINUTE_QUOTA_FEATURE,
        cached: false,
        succeeded: true,
        createdAt: { gte: monthStart },
      },
      _sum: { audioSeconds: true },
    });
    return _sum.audioSeconds ?? 0;
  }

  /** The office's IANA time zone (D-125), which decides when its month starts. */
  async officeTimeZone(): Promise<string> {
    const office = await this.prisma.db.office.findFirst({ select: { timezone: true } });
    return office?.timezone ?? DEFAULT_TIME_ZONE;
  }

  /** Pages sent to Google Vision since `monthStart` (D-142): every version with a Vision cost, whichever text was kept. */
  async visionPagesSince(monthStart: Date): Promise<number> {
    const { _sum } = await this.prisma.db.documentText.aggregate({
      where: { ocrCostUsd: { not: null }, extractedAt: { gte: monthStart } },
      _sum: { pageCount: true },
    });
    return _sum.pageCount ?? 0;
  }

  pendingInvitations(now: Date): Promise<number> {
    return this.prisma.db.officeInvitation.count({
      where: { status: 'PENDING', expiresAt: { gt: now } },
    });
  }
}
