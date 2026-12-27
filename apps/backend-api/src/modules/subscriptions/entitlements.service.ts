import { Injectable } from '@nestjs/common';
import type { PlanFeature } from '@nexlegtiq/shared-contracts';
import type { AiUsageSummary } from '@nexlegtiq/shared-contracts';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { wallClock, zonedDateTime } from '@nexlegtiq/shared-utils';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';

import {
  aiFeatureFlag,
  MINUTE_QUOTA_FEATURE,
  OWN_AI_QUOTAS,
  ownQuotaFeature,
  resolveEntitlements,
} from './entitlements';
import type { Entitlements, OwnQuotaFeature } from './entitlements';
import { StorageUsageService } from './storage-usage.service';
import { SubscriptionsRepository } from './subscriptions.repository';
import { SharedRedis } from '../../common/cache/shared-redis';
import type { RequestContext } from '../../common/context/request-context';
import { AppException, BusinessRuleException } from '../../common/errors/app.exception';
import { CacheKeys } from '../../common/tenancy/tenant-keys';
import { AppConfig } from '../../config/app-config';

const CACHE_MS = 30_000;
const CACHE_SECONDS = CACHE_MS / 1000;
// v2: the Phase 2 AI flags and quotas (D-297).
const CACHE_VERSION = 'v2';
const DATE_FIELDS = ['deletionScheduledFor', 'periodEnd', 'trialEndsAt'] as const;
const MIB = 1024n * 1024n;

/**
 * Plan limits and feature flags of an office (D-005, D-122), resolved from its subscription + plan, and the quota checks
 * features call before they add users, bytes or AI requests.
 */
@Injectable()
export class EntitlementsService {
  // Entitlements are cached in Redis (`o:{officeId}:entitlements`, 30 s, D-269), so both API containers and the worker
  // see a plan or subscription change at once. shortcut: the time zone stays per process (a change applies within 30 s).
  private readonly zones = new Map<string, { value: string; until: number }>();

  constructor(
    private readonly subscriptions: SubscriptionsRepository,
    private readonly cls: ClsService<RequestContext>,
    private readonly storage: StorageUsageService,
    private readonly redis: SharedRedis,
    private readonly config: AppConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(EntitlementsService.name);
  }

  /** Also used by the subscription guard, which runs before the request's tenant context exists. */
  async forOffice(officeId: OfficeId): Promise<Entitlements> {
    const cached = await this.cached(officeId);
    if (cached) return cached;
    const now = Date.now();
    const [rows, deletionScheduledFor] = await Promise.all([
      this.subscriptions.subscriptionOf(officeId),
      this.subscriptions.deletionScheduledFor(officeId),
    ]);
    const resolved = resolveEntitlements(rows, new Date(now));
    // A scheduled deletion makes the office read-only whatever its plan (D-251).
    const value = deletionScheduledFor
      ? { ...resolved, readOnly: true, deletionScheduledFor }
      : resolved;
    await this.best('write', () =>
      this.redis.client.set(this.key(officeId), JSON.stringify(value), 'EX', CACHE_SECONDS),
    );
    return value;
  }

  /** Drops the cached entitlements after the office's subscription changed (call it once the change committed). */
  async invalidate(officeId: OfficeId): Promise<void> {
    await this.best('invalidate', () => this.redis.client.del(this.key(officeId)));
  }

  /** Drops every office's cached entitlements: a plan's limits changed (D-173). Rare, so a SCAN is fine. */
  async invalidateAll(): Promise<void> {
    // SCAN neither adds nor strips the client's key prefix: match with it, delete without it.
    const prefix = `${this.config.redis.bullmqPrefix}:`;
    await this.best('invalidate', async () => {
      const stream = this.redis.client.scanStream({
        match: `${prefix}o:*:entitlements:*`,
        count: 500,
      });
      for await (const keys of stream as AsyncIterable<string[]>) {
        if (keys.length > 0)
          await this.redis.client.del(...keys.map((k) => k.slice(prefix.length)));
      }
    });
  }

  private key(officeId: OfficeId): string {
    // Versioned: during a rolling deploy two builds share Redis; bump it when the cached shape changes.
    return CacheKeys.tenant(officeId, 'entitlements', CACHE_VERSION);
  }

  private async cached(officeId: OfficeId): Promise<Entitlements | null> {
    const raw = await this.best('read', () => this.redis.client.get(this.key(officeId)));
    if (typeof raw !== 'string') return null;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null; // an unreadable entry is a miss: the database answers and the write replaces it
    }
    for (const field of DATE_FIELDS) {
      const value = parsed[field];
      if (typeof value === 'string') parsed[field] = new Date(value);
    }
    return parsed as unknown as Entitlements;
  }

  /** The cache is best effort: a Redis failure means reading from the database, never a failed request. */
  private async best<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (error) {
      this.logger.warn({ err: error }, `Entitlements cache ${what} failed`);
      return undefined;
    }
  }

  current(): Promise<Entitlements> {
    return this.forOffice(this.officeId());
  }

  /** 403 AUTH-102 unless the office's plan includes the feature. */
  async assertFeature(feature: PlanFeature): Promise<void> {
    if (!(await this.current()).features[feature]) {
      throw new AppException('AUTH-102', `Plan does not include ${feature}`);
    }
  }

  /** 422 BIZ-008 when adding a user (an invitation) would exceed `maxUsers`; pending invitations count as seats. */
  async assertUserSlot(): Promise<void> {
    const { maxUsers } = await this.current();
    if (maxUsers === null) return;
    if ((await this.seatsTaken()) >= maxUsers) {
      throw new BusinessRuleException('BIZ-008', 'User limit of the plan reached');
    }
  }

  /** 403 AUTH-103 when storing `bytes` more would exceed the plan's storage quota. */
  async assertStorageFor(bytes: bigint): Promise<void> {
    const { storageQuotaMb } = await this.current();
    if ((await this.storage.usedBytes()) + bytes > BigInt(storageQuotaMb) * MIB) {
      throw new AppException('AUTH-103', 'Storage quota of the plan reached');
    }
  }

  /**
   * 403 AUTH-102 unless the plan includes `feature`, when it is a Phase 2 AI feature with a flag of its own (D-297);
   * any other feature needs only the `ai` flag, which `AiAccess` checks.
   */
  async assertAiFeature(feature: string | undefined): Promise<void> {
    const flag = aiFeatureFlag(feature);
    if (flag) await this.assertFeature(flag);
  }

  /**
   * 403 AUTH-103 when the office has used its monthly AI operations (D-130, D-144) — those of `feature` when it has a
   * quota of its own (D-297), else the shared allowance; the detail says none remain and when the quota resets, so the
   * app can tell the user.
   */
  async assertAiQuota(feature?: string): Promise<void> {
    // Transcription is counted in minutes, not operations (D-298).
    if (feature === MINUTE_QUOTA_FEATURE) return this.assertTranscriptionSeconds(1);
    const own = ownQuotaFeature(feature);
    if (this.quotaOf(await this.current(), own) === null) return; // unlimited: nothing to count
    const usage = await this.aiUsage(new Date(), own);
    if (usage.remaining === 0) {
      const params = { remaining: '0', quota: String(usage.quota), resetsAt: usage.resetsAt };
      throw new AppException('AUTH-103', `Monthly ${own ?? 'AI'} quota of the plan reached`, [
        {
          field: 'aiQuota',
          message: 'validation.aiQuotaReached',
          params: own ? { ...params, feature: own } : params,
        },
      ]);
    }
  }

  /**
   * This month's AI use against the plan (D-144): `quota`/`remaining` null = unlimited. With a feature that has a quota
   * of its own, that feature's use and quota (D-297); without, the shared allowance.
   */
  async aiUsage(now = new Date(), feature?: OwnQuotaFeature): Promise<AiUsageSummary> {
    const [entitlements, month] = await Promise.all([this.current(), this.aiMonth(now)]);
    const quota = this.quotaOf(entitlements, feature);
    const used = feature
      ? await this.subscriptions.aiCallsSince(month.start, feature)
      : await this.subscriptions.aiCallsSince(month.start);
    return {
      used,
      quota,
      remaining: quota === null ? null : Math.max(0, quota - used),
      resetsAt: month.resetsAt.toISOString(),
    };
  }

  /**
   * This month's transcription against `transcriptionMinutesMonthly` (D-298), in whole minutes: the billed seconds summed
   * and rounded up. `quota`/`remaining` null = unlimited; 0 = none.
   */
  async transcriptionUsage(now = new Date()): Promise<AiUsageSummary> {
    const [{ transcriptionMinutesMonthly: quota }, month] = await Promise.all([
      this.current(),
      this.aiMonth(now),
    ]);
    const seconds = await this.subscriptions.transcribedSecondsSince(month.start);
    const used = Math.ceil(seconds / 60);
    return {
      used,
      quota,
      remaining: quota === null ? null : Math.max(0, quota - used),
      resetsAt: month.resetsAt.toISOString(),
    };
  }

  /**
   * 403 AUTH-103 unless `seconds` more of audio fit this month's transcription minutes (D-298); the detail is the shared
   * quota's, with `feature: TRANSCRIPTION` and the minutes left, so the app can tell the user.
   */
  async assertTranscriptionSeconds(seconds: number, now = new Date()): Promise<void> {
    const { transcriptionMinutesMonthly: quota } = await this.current();
    if (quota === null) return;
    const month = await this.aiMonth(now);
    const used = await this.subscriptions.transcribedSecondsSince(month.start);
    const leftSeconds = Math.max(0, quota * 60 - used);
    if (seconds <= leftSeconds) return;
    throw new AppException('AUTH-103', 'Monthly transcription minutes of the plan reached', [
      {
        field: 'aiQuota',
        message: 'validation.aiQuotaReached',
        params: {
          remaining: String(Math.floor(leftSeconds / 60)),
          quota: String(quota),
          resetsAt: month.resetsAt.toISOString(),
          feature: MINUTE_QUOTA_FEATURE,
        },
      },
    ]);
  }

  private quotaOf(entitlements: Entitlements, feature: OwnQuotaFeature | undefined): number | null {
    return feature ? entitlements[OWN_AI_QUOTAS[feature]] : entitlements.aiQuotaMonthly;
  }

  /** The office's calendar month around `now`, in its own time zone (D-092, D-144). */
  async aiMonth(now = new Date()): Promise<{ readonly start: Date; readonly resetsAt: Date }> {
    const zone = await this.timeZone();
    const [year, month] = wallClock(now, zone).date.split('-').map(Number) as [number, number];
    const first = (y: number, m: number) =>
      new Date(zonedDateTime(`${y}-${String(m).padStart(2, '0')}-01`, '00:00', zone));
    return {
      start: first(year, month),
      resetsAt: month === 12 ? first(year + 1, 1) : first(year, month + 1),
    };
  }

  /** The office's time zone, cached like the entitlements (a change applies within 30 s). */
  private async timeZone(): Promise<string> {
    const officeId = this.officeId();
    const now = Date.now();
    const hit = this.zones.get(officeId);
    if (hit && hit.until > now) return hit.value;
    const value = await this.subscriptions.officeTimeZone();
    this.zones.set(officeId, { value, until: now + CACHE_MS });
    return value;
  }

  /** Google Vision pages the office may still use this UTC month (D-142); 0 when the plan has none. */
  async visionPagesLeft(now = new Date()): Promise<number> {
    const { ocrPagesMonthly } = await this.current();
    if (ocrPagesMonthly <= 0) return 0;
    const used = await this.subscriptions.visionPagesSince(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    );
    return Math.max(0, ocrPagesMonthly - used);
  }

  /** Active users, for the usage view. */
  activeUsers(): Promise<number> {
    return this.subscriptions.activeUsers();
  }

  /**
   * Successful AI operations this month (office time zone), for the quota and the usage view: those of `feature` when it
   * has a quota of its own (D-297), else those counted against the shared allowance.
   */
  async aiCallsThisMonth(now = new Date(), feature?: OwnQuotaFeature): Promise<number> {
    const { start } = await this.aiMonth(now);
    return feature
      ? this.subscriptions.aiCallsSince(start, feature)
      : this.subscriptions.aiCallsSince(start);
  }

  /** Storage used in whole MiB, rounded up (a 1-byte file counts as 1 MB). */
  async storageMb(): Promise<number> {
    const used = await this.storage.usedBytes();
    return Number((used + MIB - 1n) / MIB);
  }

  private async seatsTaken(): Promise<number> {
    const [users, invitations] = await Promise.all([
      this.activeUsers(),
      this.subscriptions.pendingInvitations(new Date()),
    ]);
    return users + invitations;
  }

  // A missing office is a programming error (guarded routes always set it): 500 SYS-001.
  private officeId(): OfficeId {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }
}
