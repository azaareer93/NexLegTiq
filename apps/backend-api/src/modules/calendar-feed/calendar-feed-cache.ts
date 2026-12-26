import { Injectable } from '@nestjs/common';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { PinoLogger } from 'nestjs-pino';

import { SharedRedis } from '../../common/cache/shared-redis';
import { CacheKeys } from '../../common/tenancy/tenant-keys';

/** How long a built feed is served from Redis: calendar apps poll at most hourly, a change shows within this. */
export const FEED_CACHE_SECONDS = 600;

/**
 * Built feeds under `o:{officeId}:ics:{feedId}` (D-058, D-286). Best effort: a Redis failure is a miss, and a write or
 * drop that fails is logged; the feed is then built from the database. Changing, rotating or revoking a feed drops it.
 */
@Injectable()
export class CalendarFeedCache {
  constructor(
    private readonly redis: SharedRedis,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CalendarFeedCache.name);
  }

  async get(officeId: OfficeId, feedId: string): Promise<string | null> {
    try {
      return await this.redis.client.get(CacheKeys.tenant(officeId, 'ics', feedId));
    } catch (error) {
      this.logger.warn({ err: error }, 'Calendar feed cache read failed');
      return null;
    }
  }

  async set(officeId: OfficeId, feedId: string, body: string): Promise<void> {
    try {
      await this.redis.client.set(
        CacheKeys.tenant(officeId, 'ics', feedId),
        body,
        'EX',
        FEED_CACHE_SECONDS,
      );
    } catch (error) {
      this.logger.warn({ err: error }, 'Calendar feed cache write failed');
    }
  }

  async drop(officeId: OfficeId, feedId: string): Promise<void> {
    try {
      await this.redis.client.del(CacheKeys.tenant(officeId, 'ics', feedId));
    } catch (error) {
      // The old body lives at most FEED_CACHE_SECONDS more; a revoked token no longer finds the feed anyway.
      this.logger.warn({ err: error }, 'Calendar feed cache drop failed');
    }
  }
}
