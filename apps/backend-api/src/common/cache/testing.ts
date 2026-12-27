import type { SharedRedis } from './shared-redis';

/**
 * Test-only SharedRedis for unit tests that boot the app without Redis (`.overrideProvider(SharedRedis)
 * .useValue(offlineRedis())`): every command fails at once, like a Redis outage, so rate limits count in memory and
 * entitlements are read from the stubs — no connection, no reconnect loop, no boot wait.
 */
export function offlineRedis(): SharedRedis {
  const client = new Proxy(
    {},
    { get: () => () => Promise.reject(new Error('No Redis in unit tests')) },
  );
  return {
    client,
    onModuleInit: async () => undefined,
    onModuleDestroy: async () => undefined,
  } as unknown as SharedRedis;
}
