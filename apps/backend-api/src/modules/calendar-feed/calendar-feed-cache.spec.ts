import { CalendarFeedCache, FEED_CACHE_SECONDS } from './calendar-feed-cache';

const OFFICE = '01920000-0000-7000-8000-000000000001';
const KEY = `o:${OFFICE}:ics:feed-1`;

function setup(client: object) {
  const logger = { setContext: jest.fn(), warn: jest.fn() };
  return { cache: new CalendarFeedCache({ client } as never, logger as never), logger };
}

describe('CalendarFeedCache (D-058, D-286)', () => {
  it('should keep feeds under the office prefix for ten minutes', async () => {
    const client = {
      get: jest.fn().mockResolvedValue('BEGIN:VCALENDAR'),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
    };
    const { cache } = setup(client);
    await expect(cache.get(OFFICE as never, 'feed-1')).resolves.toBe('BEGIN:VCALENDAR');
    await cache.set(OFFICE as never, 'feed-1', 'body');
    await cache.drop(OFFICE as never, 'feed-1');
    expect(client.get).toHaveBeenCalledWith(KEY);
    expect(client.set).toHaveBeenCalledWith(KEY, 'body', 'EX', FEED_CACHE_SECONDS);
    expect(client.del).toHaveBeenCalledWith(KEY);
  });

  it('should treat a Redis failure as a miss and log failed writes and drops', async () => {
    const fail = () => Promise.reject(new Error('down'));
    const { cache, logger } = setup({ get: fail, set: fail, del: fail });
    await expect(cache.get(OFFICE as never, 'feed-1')).resolves.toBeNull();
    await expect(cache.set(OFFICE as never, 'feed-1', 'x')).resolves.toBeUndefined();
    await expect(cache.drop(OFFICE as never, 'feed-1')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(3);
  });
});
