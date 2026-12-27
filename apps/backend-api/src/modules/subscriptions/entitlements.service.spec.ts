import type { OfficeId, Permission } from '@nexlegtiq/shared-types';
import { permissionsFor } from '@nexlegtiq/shared-types';
import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { EntitlementsService } from './entitlements.service';
import type { StorageUsageService } from './storage-usage.service';
import { SubscriptionsController } from './subscriptions.controller';
import type { SubscriptionsRepository } from './subscriptions.repository';
import type { SharedRedis } from '../../common/cache/shared-redis';
import type { RequestContext } from '../../common/context/request-context';
import { CacheKeys } from '../../common/tenancy/tenant-keys';
import type { AppConfig } from '../../config/app-config';

const OFFICE = '01920000-0000-7000-8000-0000000000a1' as OfficeId;
const OTHER = '01920000-0000-7000-8000-0000000000a2' as OfficeId;
const PREFIX = 'nlq:';

/** The Redis commands the cache uses, in memory, honouring EX against Date.now (so fake timers apply). */
function fakeRedis() {
  const rows = new Map<string, { value: string; until: number }>();
  const live = (key: string) => {
    const row = rows.get(key);
    if (row && row.until <= Date.now()) rows.delete(key);
    return rows.get(key);
  };
  return {
    rows,
    get: jest.fn(async (key: string) => live(key)?.value ?? null),
    set: jest.fn(async (key: string, value: string, _ex: 'EX', seconds: number) => {
      rows.set(key, { value, until: Date.now() + seconds * 1000 });
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => keys.filter((key) => rows.delete(key)).length),
    // Like ioredis: SCAN returns full (prefixed) names and matches the pattern against them.
    scanStream: jest.fn(({ match }: { match: string }) => {
      const pattern = new RegExp(`^${match.replace(/[.]/g, '\\.').replace(/\*/g, '[^:]*')}$`);
      return (async function* () {
        yield [...rows.keys()].map((key) => PREFIX + key).filter((key) => pattern.test(key));
      })();
    }),
  };
}
const MIB = 1024n * 1024n;

const plan = {
  code: 'PS_FREE',
  name: 'Free',
  maxUsers: 3 as number | null,
  aiQuotaMonthly: 5 as number | null,
  contractAnalysesMonthly: 0 as number | null,
  caseQuestionsMonthly: 0 as number | null,
  transcriptionMinutesMonthly: 0 as number | null,
  storageQuotaMb: 1,
  features: {} as Record<string, boolean>,
};

function setup({
  users = 1,
  invitations = 0,
  usedBytes = 0n,
  aiCalls = 0,
  featureCalls = {} as Record<string, number>,
  timeZone = 'Asia/Hebron',
  /** The plan's limits and flags that differ from `plan`. */
  planOverrides = {} as Partial<typeof plan>,
  permissions = permissionsFor('OFFICE_MANAGER') as readonly Permission[] | undefined,
} = {}) {
  const subscriptionOf = jest.fn().mockResolvedValue([
    {
      status: 'TRIALING',
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      trialEndsAt: null,
      plan: { ...plan, ...planOverrides },
    },
  ]);
  const repository = {
    subscriptionOf,
    deletionScheduledFor: jest.fn().mockResolvedValue(null),
    activeUsers: jest.fn().mockResolvedValue(users),
    pendingInvitations: jest.fn().mockResolvedValue(invitations),
    // Without a feature: the shared count; with one: that feature's own count (D-297).
    aiCallsSince: jest.fn(async (_since: Date, feature?: string) =>
      feature === undefined ? aiCalls : (featureCalls[feature] ?? 0),
    ),
    officeTimeZone: jest.fn().mockResolvedValue(timeZone),
    transcribedSecondsSince: jest.fn().mockResolvedValue(0),
  } as unknown as SubscriptionsRepository;
  const context: Record<string, unknown> = { officeId: OFFICE, permissions };
  const cls = {
    get: jest.fn((key: string) => context[key]),
  } as unknown as ClsService<RequestContext>;
  const storage = {
    usedBytes: jest.fn().mockResolvedValue(usedBytes),
  } as unknown as StorageUsageService;
  const redis = fakeRedis();
  const logger = { setContext: jest.fn(), warn: jest.fn() };
  const service = new EntitlementsService(
    repository,
    cls,
    storage,
    { client: redis } as unknown as SharedRedis,
    { redis: { bullmqPrefix: PREFIX.slice(0, -1) } } as unknown as AppConfig,
    logger as unknown as PinoLogger,
  );
  return {
    service,
    subscriptionOf,
    repository,
    context,
    redis,
    logger,
    controller: new SubscriptionsController(service, cls),
  };
}

describe('EntitlementsService (D-122)', () => {
  afterEach(() => jest.useRealTimers());

  it('should cache each office for 30 s, apart from other offices, and reload after invalidate', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-19T12:00:00Z') });
    const { service, subscriptionOf } = setup();
    await service.forOffice(OFFICE);
    await service.current();
    expect(subscriptionOf).toHaveBeenCalledTimes(1);
    await service.forOffice(OTHER);
    expect(subscriptionOf).toHaveBeenLastCalledWith(OTHER);
    jest.advanceTimersByTime(29_999);
    await service.forOffice(OFFICE);
    expect(subscriptionOf).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1);
    await service.forOffice(OFFICE);
    expect(subscriptionOf).toHaveBeenCalledTimes(3);
    await service.invalidate(OFFICE);
    await service.current();
    expect(subscriptionOf).toHaveBeenCalledTimes(4);
  });

  it("should keep the cache in Redis under the office's tenant key (D-058, D-269)", async () => {
    const { service, redis } = setup();
    await service.forOffice(OFFICE);
    expect([...redis.rows.keys()]).toEqual([`o:${OFFICE}:entitlements:v2`]);
  });

  it('should drop every office on invalidateAll, and only the entitlements keys', async () => {
    const { service, subscriptionOf, redis } = setup();
    await service.forOffice(OFFICE);
    await service.forOffice(OTHER);
    const other = CacheKeys.tenant(OFFICE, 'ai', 'other');
    redis.rows.set(other, { value: '1', until: Date.now() + 60_000 });
    await service.invalidateAll();
    expect([...redis.rows.keys()]).toEqual([other]);
    await service.forOffice(OFFICE);
    expect(subscriptionOf).toHaveBeenCalledTimes(3);
  });

  it('should read from the database, and log, when Redis fails', async () => {
    const { service, subscriptionOf, redis, logger } = setup();
    redis.get.mockRejectedValue(new Error('down'));
    redis.set.mockRejectedValue(new Error('down'));
    redis.del.mockRejectedValue(new Error('down'));
    await expect(service.forOffice(OFFICE)).resolves.toMatchObject({ status: 'TRIALING' });
    await expect(service.forOffice(OFFICE)).resolves.toMatchObject({ status: 'TRIALING' });
    await expect(service.invalidate(OFFICE)).resolves.toBeUndefined();
    expect(subscriptionOf).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('should make an office with a scheduled deletion read-only whatever its plan (D-251)', async () => {
    const { service, repository } = setup();
    const when = new Date('2026-12-27T10:00:00Z');
    jest.mocked(repository.deletionScheduledFor).mockResolvedValue(when);
    await expect(service.forOffice(OFFICE)).resolves.toMatchObject({
      status: 'TRIALING',
      readOnly: true,
      deletionScheduledFor: when,
    });
    // From the cache too: dates come back as dates, not strings.
    const cached = await service.forOffice(OFFICE);
    expect(cached.deletionScheduledFor).toEqual(when);
    expect(cached.periodEnd).toBeInstanceOf(Date);
  });

  it('should count pending invitations as seats and allow unlimited plans', async () => {
    await expect(setup({ users: 2 }).service.assertUserSlot()).resolves.toBeUndefined();
    await expect(
      setup({ users: 2, invitations: 1 }).service.assertUserSlot(),
    ).rejects.toMatchObject({ code: 'BIZ-008' });
    await expect(
      setup({ users: 99, planOverrides: { maxUsers: null } }).service.assertUserSlot(),
    ).resolves.toBeUndefined();
  });

  it('should check storage and AI against the quotas, and features against the flags', async () => {
    const { service } = setup({ usedBytes: MIB - 10n });
    await expect(service.assertStorageFor(10n)).resolves.toBeUndefined();
    await expect(service.assertStorageFor(11n)).rejects.toMatchObject({ code: 'AUTH-103' });
    await expect(setup({ aiCalls: 4 }).service.assertAiQuota()).resolves.toBeUndefined();
    await expect(setup({ aiCalls: 5 }).service.assertAiQuota()).rejects.toMatchObject({
      code: 'AUTH-103',
    });
    await expect(service.assertFeature('ai')).resolves.toBeUndefined();
    await expect(service.assertFeature('googleVisionOcr')).rejects.toMatchObject({
      code: 'AUTH-102',
    });
  });

  it('should round storage up to whole MiB', async () => {
    expect(await setup({ usedBytes: 0n }).service.storageMb()).toBe(0);
    expect(await setup({ usedBytes: 1n }).service.storageMb()).toBe(1);
    expect(await setup({ usedBytes: 2n * MIB }).service.storageMb()).toBe(2);
  });

  it('should fail loudly without an office in the request context', () => {
    const { service, context } = setup();
    delete context['officeId'];
    expect(() => service.current()).toThrow('No office in the request context');
  });

  it('should answer the subscription view with limits and usage for a manager', async () => {
    const view = await setup({ users: 2, usedBytes: MIB + 1n }).controller.get();
    expect(view).toMatchObject({
      plan: { code: 'PS_FREE', name: 'Free' },
      status: 'TRIALING',
      readOnly: false,
      trialEndsAt: null,
      limits: {
        users: 3,
        storageMb: 1,
        aiMonthly: 5,
        contractAnalysesMonthly: 0,
        caseQuestionsMonthly: 0,
        transcriptionMinutesMonthly: 0,
      },
      usage: {
        users: 2,
        storageMb: 2,
        aiThisMonth: 0,
        contractAnalysesThisMonth: 0,
        caseQuestionsThisMonth: 0,
        transcriptionMinutesThisMonth: 0,
        aiResetsAt: expect.any(String),
      },
    });
    expect(view.periodEnd).toMatch(/Z$/);
  });

  it('should leave limits and usage out for anyone without manage:subscription, without counting', async () => {
    const { controller, service } = setup({ permissions: permissionsFor('EXTERNAL_COLLABORATOR') });
    const activeUsers = jest.spyOn(service, 'activeUsers');
    expect(await controller.get()).toMatchObject({
      status: 'TRIALING',
      readOnly: false,
      limits: null,
      usage: null,
    });
    expect(activeUsers).not.toHaveBeenCalled();
  });

  describe('AI quota month (D-144)', () => {
    it("should start and reset the month at midnight in the office's time zone", async () => {
      // 30 Nov 23:30 UTC is already 1 Dec 01:30 in Hebron (UTC+2): December's count.
      const { service, repository } = setup({ aiCalls: 2 });
      const month = await service.aiMonth(new Date('2026-11-30T23:30:00Z'));
      expect(month.start.toISOString()).toBe('2026-11-30T22:00:00.000Z');
      expect(month.resetsAt.toISOString()).toBe('2026-12-31T22:00:00.000Z');
      await service.aiCallsThisMonth(new Date('2026-11-30T23:30:00Z'));
      expect(jest.mocked(repository.aiCallsSince)).toHaveBeenCalledWith(month.start);
      const utc = await setup({ timeZone: 'UTC' }).service.aiMonth(
        new Date('2026-11-30T23:30:00Z'),
      );
      expect(utc.start.toISOString()).toBe('2026-11-01T00:00:00.000Z');
      expect(utc.resetsAt.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    });

    it('should roll December over into January of the next year', async () => {
      const month = await setup({ timeZone: 'UTC' }).service.aiMonth(
        new Date('2026-12-15T10:00:00Z'),
      );
      expect(month.resetsAt.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    });

    it('should report used, remaining and the reset, and say none remain when refusing', async () => {
      await expect(
        setup({ aiCalls: 3 }).service.aiUsage(new Date('2026-10-20T10:00:00Z')),
      ).resolves.toEqual({
        used: 3,
        quota: 5,
        remaining: 2,
        resetsAt: '2026-10-31T22:00:00.000Z',
      });
      await expect(
        setup({ aiCalls: 9, planOverrides: { aiQuotaMonthly: null } }).service.aiUsage(),
      ).resolves.toMatchObject({
        used: 9,
        quota: null,
        remaining: null,
      });
      await expect(
        setup({ aiCalls: 9, planOverrides: { aiQuotaMonthly: null } }).service.assertAiQuota(),
      ).resolves.toBeUndefined();
      await expect(setup({ aiCalls: 7 }).service.assertAiQuota()).rejects.toMatchObject({
        code: 'AUTH-103',
        details: [
          {
            field: 'aiQuota',
            message: 'validation.aiQuotaReached',
            params: { remaining: '0', quota: '5', resetsAt: expect.any(String) },
          },
        ],
      });
    });
  });
  describe('Phase 2 AI features (D-297)', () => {
    it('should refuse a Phase 2 feature the plan does not include, and only those features', async () => {
      const free = setup().service;
      await expect(free.assertAiFeature('CONTRACT_ANALYSIS')).rejects.toMatchObject({
        code: 'AUTH-102',
      });
      await expect(free.assertAiFeature('TRANSCRIPTION')).rejects.toMatchObject({
        code: 'AUTH-102',
      });
      // Summaries and research need only the `ai` flag.
      await expect(free.assertAiFeature('document-summary')).resolves.toBeUndefined();
      await expect(free.assertAiFeature(undefined)).resolves.toBeUndefined();
      const paid = setup({
        planOverrides: { features: { contractAnalysis: true, caseQa: true } },
      }).service;
      await expect(paid.assertAiFeature('CONTRACT_ANALYSIS')).resolves.toBeUndefined();
      await expect(paid.assertAiFeature('CASE_QA')).resolves.toBeUndefined();
      await expect(paid.assertAiFeature('EVIDENCE')).rejects.toMatchObject({ code: 'AUTH-102' });
    });

    it('should count contract analyses and case questions against their own quotas, not the shared one', async () => {
      const { service, repository } = setup({
        aiCalls: 5,
        planOverrides: { contractAnalysesMonthly: 20, caseQuestionsMonthly: 200 },
        featureCalls: { CONTRACT_ANALYSIS: 19, CASE_QA: 200 },
      });
      // The shared allowance is used up, but a contract analysis is still within its own quota.
      await expect(service.assertAiQuota()).rejects.toMatchObject({ code: 'AUTH-103' });
      await expect(service.assertAiQuota('CONTRACT_ANALYSIS')).resolves.toBeUndefined();
      expect(jest.mocked(repository.aiCallsSince)).toHaveBeenLastCalledWith(
        expect.any(Date),
        'CONTRACT_ANALYSIS',
      );
      await expect(service.assertAiQuota('CASE_QA')).rejects.toMatchObject({
        code: 'AUTH-103',
        details: [
          {
            field: 'aiQuota',
            message: 'validation.aiQuotaReached',
            params: {
              remaining: '0',
              quota: '200',
              resetsAt: expect.any(String),
              feature: 'CASE_QA',
            },
          },
        ],
      });
      // Evidence keeps counting against the shared allowance.
      await expect(service.assertAiQuota('EVIDENCE')).rejects.toMatchObject({ code: 'AUTH-103' });
    });

    it('should refuse a feature whose quota is 0 and never count an unlimited one', async () => {
      await expect(setup().service.assertAiQuota('CONTRACT_ANALYSIS')).rejects.toMatchObject({
        code: 'AUTH-103',
      });
      const { service, repository } = setup({ planOverrides: { caseQuestionsMonthly: null } });
      await expect(service.assertAiQuota('CASE_QA')).resolves.toBeUndefined();
      expect(jest.mocked(repository.aiCallsSince)).not.toHaveBeenCalled();
    });

    it("should report a feature's own use and quota", async () => {
      await expect(
        setup({
          planOverrides: { contractAnalysesMonthly: 20 },
          featureCalls: { CONTRACT_ANALYSIS: 7 },
        }).service.aiUsage(new Date('2026-10-20T10:00:00Z'), 'CONTRACT_ANALYSIS'),
      ).resolves.toEqual({
        used: 7,
        quota: 20,
        remaining: 13,
        resetsAt: '2026-10-31T22:00:00.000Z',
      });
    });
  });

  describe('transcription minutes (D-298)', () => {
    const at = new Date('2026-10-20T10:00:00Z');
    /** `setup` with this many seconds already transcribed this month. */
    const transcribed = (seconds: number, options: Parameters<typeof setup>[0] = {}) => {
      const office = setup(options);
      jest.mocked(office.repository.transcribedSecondsSince).mockResolvedValue(seconds);
      return office;
    };

    it('should count billed seconds in whole minutes, rounded up', async () => {
      await expect(
        transcribed(61, {
          planOverrides: { transcriptionMinutesMonthly: 120 },
        }).service.transcriptionUsage(at),
      ).resolves.toEqual({
        used: 2,
        quota: 120,
        remaining: 118,
        resetsAt: '2026-10-31T22:00:00.000Z',
      });
      await expect(
        setup({ planOverrides: { transcriptionMinutesMonthly: null } }).service.transcriptionUsage(
          at,
        ),
      ).resolves.toMatchObject({ quota: null, remaining: null });
    });

    it('should refuse audio that does not fit the minutes left, and never use the shared allowance', async () => {
      const nearly = transcribed(90, {
        planOverrides: { transcriptionMinutesMonthly: 2 },
        aiCalls: 99,
      });
      await expect(nearly.service.assertTranscriptionSeconds(30, at)).resolves.toBeUndefined();
      await expect(nearly.service.assertTranscriptionSeconds(31, at)).rejects.toMatchObject({
        code: 'AUTH-103',
        details: [
          {
            field: 'aiQuota',
            params: { remaining: '0', quota: '2', feature: 'TRANSCRIPTION' },
          },
        ],
      });
      // Before queueing: at least a second left (the real length is checked by the worker).
      await expect(nearly.service.assertAiQuota('TRANSCRIPTION')).resolves.toBeUndefined();
      await expect(setup().service.assertAiQuota('TRANSCRIPTION')).rejects.toMatchObject({
        code: 'AUTH-103',
      });
      await expect(
        transcribed(999_999, {
          planOverrides: { transcriptionMinutesMonthly: null },
        }).service.assertTranscriptionSeconds(3600, at),
      ).resolves.toBeUndefined();
      expect(nearly.repository.aiCallsSince).not.toHaveBeenCalled();
    });
  });
});
