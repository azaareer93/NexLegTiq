import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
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
export class SharedRedis implements OnModuleDestroy {
  readonly client: Redis;

  constructor(config: AppConfig, logger: PinoLogger) {
    logger.setContext(SharedRedis.name);
    // Connects at boot and never queues: while Redis is down or slow a command fails at once (or after 500 ms), so
    // the callers' fail-open path answers instead of every request waiting on reconnects.
    this.client = new Redis({
      ...redisConnectionOptions(config.redis.url),
      enableOfflineQueue: false,
      commandTimeout: 500,
      maxRetriesPerRequest: 1,
      keyPrefix: `${config.redis.bullmqPrefix}:`,
    });
    this.client.on('error', (error) => logger.warn({ err: error }, 'Shared Redis error'));
  }

  async onModuleDestroy(): Promise<void> {
    await closeRedis(this.client);
  }
}
