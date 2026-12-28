import type { PinoLogger } from 'nestjs-pino';

import { ReplayGuard } from './replay-guard';
import type { SharedRedis } from '../../common/cache/shared-redis';

function guardOver(client: object) {
  const warn = jest.fn();
  const guard = new ReplayGuard(
    { client } as unknown as SharedRedis,
    { setContext: jest.fn(), warn } as unknown as PinoLogger,
  );
  return { guard, warn };
}

describe('ReplayGuard', () => {
  it('should remember a token for longer than a signature stays valid, and see it again', async () => {
    const set = jest.fn();
    const exists = jest.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    const { guard } = guardOver({ set, exists });
    await expect(guard.seen('t1')).resolves.toBe(false);
    await guard.remember('t1');
    expect(set).toHaveBeenCalledWith('inbound-email:token:t1', '1', 'EX', 12 * 60 * 60 + 600);
    await expect(guard.seen('t1')).resolves.toBe(true);
  });

  it('should let posts through, logged, while Redis is down', async () => {
    const down = jest.fn().mockRejectedValue(new Error('redis down'));
    const { guard, warn } = guardOver({ set: down, exists: down });
    await expect(guard.seen('t1')).resolves.toBe(false);
    await expect(guard.remember('t1')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
