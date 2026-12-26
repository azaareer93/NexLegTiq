import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

import type { OfficeId } from '@nexlegtiq/shared-types';
import type { ClsService } from 'nestjs-cls';
import type { PinoLogger } from 'nestjs-pino';

import { RedisThrottlerStorage } from './redis-throttler.storage';
import { SharedRedis } from './shared-redis';
import { AppConfig } from '../../config/app-config';
import { integrationEnv } from '../../config/env.fixture';
import { parseEnv } from '../../config/env.schema';
import { EntitlementsService } from '../../modules/subscriptions/entitlements.service';
import type { StorageUsageService } from '../../modules/subscriptions/storage-usage.service';
import type { SubscriptionsRepository } from '../../modules/subscriptions/subscriptions.repository';
import type { RequestContext } from '../context/request-context';

const logger = { setContext: jest.fn(), warn: jest.fn() } as unknown as PinoLogger;

/** Two "API containers": separate connections to the same Redis (D-269). */
describe('state shared by every API container (D-269, real Redis)', () => {
  const config = new AppConfig(parseEnv(integrationEnv()));
  const containers = [new SharedRedis(config, logger), new SharedRedis(config, logger)] as const;

  // No offline queue: commands sent before the connection is up fail open, so wait for it like a booted container.
  beforeAll(async () => {
    await Promise.all(
      containers.map(({ client }) =>
        client.status === 'ready' ? undefined : once(client, 'ready'),
      ),
    );
  });

  afterAll(async () => {
    await Promise.all(containers.map((redis) => redis.onModuleDestroy()));
  });

  it('should count one limit across both containers and block once it is passed', async () => {
    const a = new RedisThrottlerStorage(containers[0], logger);
    const b = new RedisThrottlerStorage(containers[1], logger);
    const key = `test-${randomUUID()}`;
    const hit = (storage: RedisThrottlerStorage) =>
      storage.increment(key, 60_000, 3, 60_000, 'default');

    expect(await hit(a)).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(await hit(b)).toMatchObject({ totalHits: 2, isBlocked: false });
    expect(await hit(a)).toMatchObject({ totalHits: 3, isBlocked: false });
    const fourth = await hit(b);
    expect(fourth).toMatchObject({ totalHits: 4, isBlocked: true });
    expect(fourth.timeToBlockExpire).toBeGreaterThan(55);
    // Still blocked from the other container.
    expect(await hit(a)).toMatchObject({ isBlocked: true });
  });

  it('should not count hits during a block, and open a fresh window after it (like the in-memory storage)', async () => {
    const storage = new RedisThrottlerStorage(containers[0], logger);
    const key = `test-${randomUUID()}`;
    const hit = () => storage.increment(key, 300, 1, 300, 'default');
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(await hit()).toMatchObject({ isBlocked: true });
    // A client retrying through the 429s must not stretch its own block.
    for (let i = 0; i < 5; i += 1) expect(await hit()).toMatchObject({ isBlocked: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it('should show a plan change made in one container to the other at once', async () => {
    const officeId = randomUUID() as OfficeId;
    let status = 'ACTIVE';
    const repository = {
      subscriptionOf: jest.fn(async () => [
        {
          status,
          currentPeriodEnd: new Date(Date.now() + 86_400_000),
          trialEndsAt: null,
          plan: {
            code: 'P',
            name: 'P',
            maxUsers: null,
            aiQuotaMonthly: null,
            storageQuotaMb: 1,
            features: {},
          },
        },
      ]),
      deletionScheduledFor: jest.fn(async () => null),
    } as unknown as SubscriptionsRepository;
    const container = (redis: SharedRedis) =>
      new EntitlementsService(
        repository,
        {} as ClsService<RequestContext>,
        {} as StorageUsageService,
        redis,
        config,
        logger,
      );
    const a = container(containers[0]);
    const b = container(containers[1]);

    await expect(a.forOffice(officeId)).resolves.toMatchObject({ status: 'ACTIVE' });
    // The second container reads the first one's entry instead of the database.
    await expect(b.forOffice(officeId)).resolves.toMatchObject({ status: 'ACTIVE' });
    expect(repository.subscriptionOf).toHaveBeenCalledTimes(1);

    status = 'CANCELLED';
    await a.invalidate(officeId);
    await expect(b.forOffice(officeId)).resolves.toMatchObject({
      status: 'CANCELLED',
      readOnly: true,
    });

    status = 'ACTIVE';
    await b.invalidateAll();
    await expect(a.forOffice(officeId)).resolves.toMatchObject({ status: 'ACTIVE' });
  });
});
