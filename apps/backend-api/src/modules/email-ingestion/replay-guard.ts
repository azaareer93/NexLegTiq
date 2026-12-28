import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { SIGNATURE_MAX_AGE_SECONDS } from './mailgun-signature';
import { SharedRedis } from '../../common/cache/shared-redis';

const key = (token: string) => `inbound-email:token:${token}`;

/**
 * Signature tokens already handled (D-300), kept as long as a signature is valid. Remembered only after a post was
 * handled, so Mailgun's retry of a failed post (same token) still goes through. Best effort like every SharedRedis use:
 * with Redis down a replay is not caught here, and the Message-Id dedupe still keeps it out of the file.
 */
@Injectable()
export class ReplayGuard {
  constructor(
    private readonly redis: SharedRedis,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ReplayGuard.name);
  }

  async seen(token: string): Promise<boolean> {
    try {
      return (await this.redis.client.exists(key(token))) === 1;
    } catch (error) {
      this.logger.warn({ err: error }, 'Replay check skipped (Redis)');
      return false;
    }
  }

  async remember(token: string): Promise<void> {
    try {
      await this.redis.client.set(key(token), '1', 'EX', SIGNATURE_MAX_AGE_SECONDS + 600);
    } catch (error) {
      this.logger.warn({ err: error }, 'Signature token not remembered (Redis)');
    }
  }
}
