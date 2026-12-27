import { CalendarFeedReader } from './calendar-feed-reader';
import { hashOpaqueToken } from '../../common/auth/opaque-token';
import {
  PermissionDeniedException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';

const OFFICE = '01920000-0000-7000-8000-000000000001';
const USER = '01920000-0000-7000-8000-000000000002';
const TOKEN = 'A'.repeat(43);
const AT = new Date(Date.now() + 86_400_000);

const feedRow = (overrides: object = {}, user: object = {}, office: object = {}) => ({
  id: 'feed-1',
  officeId: OFFICE,
  userId: USER,
  includeTasks: true,
  includeClientNames: false,
  fetchCount: 4,
  user: {
    isActive: true,
    role: 'LAWYER',
    uiLanguage: 'EN',
    office: { isActive: true, purgedAt: null, timezone: 'Asia/Hebron' },
    ...user,
    ...('office' in user
      ? {}
      : { office: { isActive: true, purgedAt: null, timezone: 'Asia/Hebron', ...office } }),
  },
  ...overrides,
});

function setup(feed: object | null = feedRow()) {
  const store: Record<string, unknown> = {};
  const cls = { set: jest.fn((key: string, value: unknown) => (store[key] = value)) };
  const unscoped = { calendarFeed: { findUnique: jest.fn().mockResolvedValue(feed) } };
  const db = {
    calendarFeed: { update: jest.fn().mockResolvedValue({}) },
    auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
    session: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 's1',
          sessionType: 'HEARING',
          startsAt: AT,
          endsAt: null,
          courtRoom: null,
          updatedAt: AT,
          court: null,
          file: { id: 'f1', fileNumber: '2026-LIT-00001', title: 'T', clients: [] },
        },
      ]),
    },
    task: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 't1', title: 'Brief', dueDate: AT, updatedAt: AT, file: null }]),
    },
  };
  const prisma = { db, unscoped: () => unscoped };
  const files = { visibleWhere: jest.fn().mockReturnValue({ deletedAt: null }) };
  const cache = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const config = { mail: { officeAppUrl: 'https://app.test' } };
  const logger = { setContext: jest.fn(), error: jest.fn() };
  const reader = new CalendarFeedReader(
    cls as never,
    prisma as never,
    files as never,
    cache as never,
    audit as never,
    config as never,
    logger as never,
  );
  return { reader, store, unscoped, db, files, cache, audit, logger };
}

describe('CalendarFeedReader (D-286)', () => {
  it('should find the feed by token hash, act as its owner and serve hearings and tasks', async () => {
    const { reader, store, unscoped, db, cache, audit } = setup();
    const body = await reader.read(`${TOKEN}.ics`);
    expect(unscoped.calendarFeed.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashOpaqueToken(TOKEN) } }),
    );
    expect(store).toMatchObject({
      officeId: OFFICE,
      userId: USER,
      role: 'LAWYER',
      realm: 'OFFICE',
    });
    expect(store['permissions']).toEqual(expect.arrayContaining(['view:assigned:cases']));
    expect(body).toContain('UID:session-s1@nexlegtiq');
    expect(body).toContain('UID:task-t1@nexlegtiq');
    expect(body).toContain('X-WR-TIMEZONE:Asia/Hebron');
    // Cancelled hearings are left out; only "my" hearings are read.
    const where = JSON.stringify(db.session.findMany.mock.calls[0][0].where);
    expect(where).toContain('"isCancelled":false');
    expect(where).toContain(`"attendingLawyerId":"${USER}"`);
    expect(db.session.findMany.mock.calls[0][0].select.file.select.clients.take).toBe(0);
    expect(cache.set).toHaveBeenCalledWith(OFFICE, 'feed-1', body);
    expect(db.calendarFeed.update).toHaveBeenCalledWith({
      where: { id: 'feed-1' },
      data: { fetchCount: { increment: 1 }, lastFetchedAt: expect.any(Date) },
    });
    expect(audit.log).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: 'VIEW',
        entityType: 'CalendarFeed',
        newValues: { fetchesSinceIssued: 5 },
      }),
    );
  });

  it('should serve a cached body, still counting the fetch, and audit once a day', async () => {
    const { reader, db, cache, audit } = setup();
    cache.get.mockResolvedValue('CACHED');
    db.auditLog.findFirst.mockResolvedValue({ id: 'a1' });
    await expect(reader.read(TOKEN)).resolves.toBe('CACHED');
    expect(db.session.findMany).not.toHaveBeenCalled();
    expect(db.calendarFeed.update).toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('should leave tasks out when not wanted and read the primary client when opted in', async () => {
    const { reader, db } = setup(feedRow({ includeTasks: false, includeClientNames: true }));
    const body = await reader.read(TOKEN);
    expect(db.task.findMany).not.toHaveBeenCalled();
    expect(body).not.toContain('task-');
    expect(db.session.findMany.mock.calls[0][0].select.file.select.clients.take).toBe(1);
  });

  it.each([
    ['a malformed token', null, 'short'],
    ['an unknown or revoked token', null, TOKEN],
    ['a deactivated user', feedRow({}, { isActive: false }), TOKEN],
    ['a suspended office', feedRow({}, {}, { isActive: false }), TOKEN],
    ['a purged office', feedRow({}, {}, { purgedAt: new Date() }), TOKEN],
  ])('should answer 404 for %s', async (_case, feed, token) => {
    const { reader, unscoped } = setup(feed);
    await expect(reader.read(token)).rejects.toBeInstanceOf(ResourceNotFoundException);
    if (token === 'short') expect(unscoped.calendarFeed.findUnique).not.toHaveBeenCalled();
  });

  it('should answer 404 when the owner may not see cases at all', async () => {
    const { reader, files } = setup();
    files.visibleWhere.mockImplementation(() => {
      throw new PermissionDeniedException();
    });
    await expect(reader.read(TOKEN)).rejects.toBeInstanceOf(ResourceNotFoundException);
  });

  it('should serve the feed even when recording the fetch fails', async () => {
    const { reader, db, logger } = setup();
    db.calendarFeed.update.mockRejectedValue(new Error('db down for writes'));
    await expect(reader.read(TOKEN)).resolves.toContain('BEGIN:VCALENDAR');
    expect(logger.error).toHaveBeenCalled();
  });
});
