import type { PinoLogger } from 'nestjs-pino';

import { RedisThrottlerStorage } from './redis-throttler.storage';
import type { SharedRedis } from './shared-redis';

function storage(evalResult: () => Promise<unknown>) {
  const evalMock = jest.fn(evalResult);
  const logger = { setContext: jest.fn(), warn: jest.fn() };
  const store = new RedisThrottlerStorage(
    { client: { eval: evalMock } } as unknown as SharedRedis,
    logger as unknown as PinoLogger,
  );
  return { store, evalMock, logger };
}

describe('RedisThrottlerStorage (D-269)', () => {
  it('should count under one key per throttler and report seconds left in the window', async () => {
    const { store, evalMock } = storage(async () => [2, 41_200, -2]);
    await expect(store.increment('k1', 60_000, 5, 60_000, 'default')).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 42,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    expect(evalMock).toHaveBeenCalledWith(
      expect.any(String),
      2,
      'throttle:default:k1',
      'throttle:default:k1:blocked',
      60_000,
      5,
      60_000,
    );
  });

  it('should report a block and its seconds left once the limit is passed', async () => {
    const { store } = storage(async () => [6, 30_000, 59_500]);
    await expect(store.increment('k1', 60_000, 5, 60_000, 'default')).resolves.toEqual({
      totalHits: 6,
      timeToExpire: 30,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  it("should count in this container's memory, and log, when Redis fails: limits loosen, never vanish", async () => {
    const { store, logger } = storage(async () => {
      throw new Error('Connection is closed.');
    });
    const hit = () => store.increment('k1', 60_000, 2, 60_000, 'default');
    await expect(hit()).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
    await expect(hit()).resolves.toMatchObject({ totalHits: 2, isBlocked: false });
    await expect(hit()).resolves.toMatchObject({ isBlocked: true });
    expect(logger.warn).toHaveBeenCalled();
    store.onApplicationShutdown();
  });
});
