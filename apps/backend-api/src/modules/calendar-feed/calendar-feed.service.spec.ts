import { CalendarFeedService, feedPath } from './calendar-feed.service';
import { hashOpaqueToken } from '../../common/auth/opaque-token';
import { ResourceNotFoundException } from '../../common/errors/app.exception';

const OFFICE = '01920000-0000-7000-8000-000000000001';
const USER = '01920000-0000-7000-8000-000000000002';
const CREATED = new Date('2026-12-21T10:00:00.000Z');
const row = {
  id: 'feed-1',
  includeTasks: true,
  includeClientNames: false,
  createdAt: CREATED,
  lastFetchedAt: null,
};

function setup(existing: object | null = null) {
  const tx = {
    calendarFeed: {
      findFirst: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
      delete: jest.fn().mockResolvedValue(row),
    },
  };
  const store: Record<string, string> = { userId: USER, officeId: OFFICE };
  const cls = { get: jest.fn((key: string) => store[key]) };
  const prisma = { db: tx };
  const uow = { run: jest.fn((work: (t: typeof tx) => unknown) => work(tx)) };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const cache = { drop: jest.fn().mockResolvedValue(undefined) };
  const service = new CalendarFeedService(
    cls as never,
    prisma as never,
    uow as never,
    audit as never,
    cache as never,
  );
  return { service, tx, audit, cache, store };
}

describe('CalendarFeedService (D-286)', () => {
  it('should answer "not active" with the defaults when the caller has no feed', async () => {
    const { service } = setup();
    await expect(service.get()).resolves.toEqual({
      active: false,
      includeTasks: true,
      includeClientNames: false,
      createdAt: null,
      lastFetchedAt: null,
    });
  });

  it('should show an existing feed without its link', async () => {
    const { service, tx } = setup();
    tx.calendarFeed.findFirst.mockResolvedValue({ ...row, lastFetchedAt: CREATED });
    const feed = await service.get();
    expect(feed).toEqual({
      active: true,
      includeTasks: true,
      includeClientNames: false,
      createdAt: CREATED.toISOString(),
      lastFetchedAt: CREATED.toISOString(),
    });
    expect(feed).not.toHaveProperty('path');
  });

  it('should issue a link once, storing only the token hash, and audit it', async () => {
    const { service, tx, audit, cache } = setup();
    const issued = await service.issue({});
    const token = /\/api\/v1\/ics\/([A-Za-z0-9_-]{43})\.ics$/.exec(issued.path)?.[1];
    expect(token).toBeDefined();
    expect(issued.path).toBe(feedPath(token ?? ''));
    expect(tx.calendarFeed.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          officeId: OFFICE,
          userId: USER,
          tokenHash: hashOpaqueToken(token ?? ''),
          includeTasks: true,
          includeClientNames: false,
        },
      }),
    );
    expect(JSON.stringify(tx.calendarFeed.create.mock.calls)).not.toContain(token);
    expect(audit.log).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: 'CREATE', entityId: 'feed-1' }),
    );
    expect(cache.drop).not.toHaveBeenCalled();
  });

  it('should rotate an existing link: new hash, counters reset, cache dropped', async () => {
    const { service, tx, audit, cache } = setup({ id: 'feed-1' });
    const issued = await service.issue({ includeTasks: false, includeClientNames: true });
    expect(issued).toMatchObject({ active: true, includeTasks: false, includeClientNames: true });
    expect(tx.calendarFeed.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'feed-1' },
        data: expect.objectContaining({ fetchCount: 0, lastFetchedAt: null }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'UPDATE',
        newValues: expect.objectContaining({ linkRotated: true }),
      }),
    );
    expect(cache.drop).toHaveBeenCalledWith(OFFICE, 'feed-1');
  });

  it('should change the options of an existing feed and 404 without one', async () => {
    const { service, tx, audit, cache } = setup({
      id: 'feed-1',
      includeTasks: true,
      includeClientNames: false,
    });
    await expect(service.update({ includeTasks: false })).resolves.toMatchObject({
      includeTasks: false,
    });
    expect(audit.log).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        oldValues: { includeTasks: true, includeClientNames: false },
        newValues: { includeTasks: false },
      }),
    );
    expect(cache.drop).toHaveBeenCalledWith(OFFICE, 'feed-1');

    const none = setup();
    await expect(none.service.update({ includeTasks: false })).rejects.toBeInstanceOf(
      ResourceNotFoundException,
    );
  });

  it('should revoke a feed, and do nothing when there is none', async () => {
    const { service, tx, audit, cache } = setup({ id: 'feed-1' });
    await service.revoke();
    expect(tx.calendarFeed.delete).toHaveBeenCalledWith({ where: { id: 'feed-1' } });
    expect(audit.log).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'DELETE' }));
    expect(cache.drop).toHaveBeenCalledWith(OFFICE, 'feed-1');

    const none = setup();
    await none.service.revoke();
    expect(none.tx.calendarFeed.delete).not.toHaveBeenCalled();
    expect(none.cache.drop).not.toHaveBeenCalled();
  });

  it('should refuse to run without a caller or office in the context', async () => {
    const noUser = setup();
    delete noUser.store['userId'];
    await expect(noUser.service.get()).rejects.toThrow('No caller');
    const noOffice = setup({ id: 'feed-1' });
    delete noOffice.store['officeId'];
    await expect(noOffice.service.revoke()).rejects.toThrow('No office');
  });
});
