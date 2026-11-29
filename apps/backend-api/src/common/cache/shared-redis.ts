import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';

import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';

import { AppConfig } from '../../config/app-config';
import { redisConnectionOptions } from '../queue/redis-connection';
import { closeRedis } from '../realtime/rooms';

/**
 * One Redis connection per process for state every API container must share (D-269): rate-limit counters and the
 * entitlements cache. Callers treat it as best effort — a failed command never fails the request.
 */
@Injectable()
export class SharedRedis implements OnModuleInit, OnModuleDestroy {
  readonly client: Redis;

  constructor(config: AppConfig, logger: PinoLogger) {
    logger.setContext(SharedRedis.name);
    // Connects at boot and never queues: while Redis is down or slow a command fails at once (or after 500 ms), so
    // the callers' fail-open path answers instead of every request waiting on reconnects.
    this.client = new Redis({
      ...redisConnectionOptions(config.redis.url),
      enableOfflineQueue: false,
      commandTimeout: 500,
      keyPrefix: `${config.redis.bullmqPrefix}:`,
    });
    this.client.on('error', (error) => logger.warn({ err: error }, 'Shared Redis error'));
  }

  /** Boot waits for the connection (at most 5 s), so the first requests are counted; a Redis outage never blocks boot. */
  async onModuleInit(): Promise<void> {
    if (this.client.status === 'ready') return;
    await Promise.race([once(this.client, 'ready'), setTimeout(5_000)]).catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await closeRedis(this.client);
  }
}
