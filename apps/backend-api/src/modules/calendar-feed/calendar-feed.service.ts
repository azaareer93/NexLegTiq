import { Injectable } from '@nestjs/common';
import type {
  CalendarFeed,
  IssueCalendarFeedRequest,
  IssuedCalendarFeed,
  UpdateCalendarFeedRequest,
} from '@nexlegtiq/shared-contracts';
import type { OfficeId, UserId } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';

import { CalendarFeedCache } from './calendar-feed-cache';
import { AuditService } from '../../common/audit/audit.service';
import { hashOpaqueToken, newOpaqueToken } from '../../common/auth/opaque-token';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';

const FEED_SELECT = {
  id: true,
  includeTasks: true,
  includeClientNames: true,
  createdAt: true,
  lastFetchedAt: true,
} as const;

type FeedRow = {
  readonly includeTasks: boolean;
  readonly includeClientNames: boolean;
  readonly createdAt: Date;
  readonly lastFetchedAt: Date | null;
};

const NONE: CalendarFeed = {
  active: false,
  includeTasks: true,
  includeClientNames: false,
  createdAt: null,
  lastFetchedAt: null,
};

/** The feed's public path; the token is in it, so it is returned only when issued. */
export const feedPath = (token: string) => `/api/v1/ics/${token}.ics`;

/**
 * The caller's own calendar subscription (MVP-200, D-286): one per user. Issuing a link stores only the token's SHA-256
 * and returns the token once; issuing again rotates it (the old link stops at once); revoking deletes the feed. Each
 * change is audited and drops the cached feed body.
 */
@Injectable()
export class CalendarFeedService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly audit: AuditService,
    private readonly cache: CalendarFeedCache,
  ) {}

  async get(): Promise<CalendarFeed> {
    const feed = await this.prisma.db.calendarFeed.findFirst({
      where: { userId: this.userId() },
      select: FEED_SELECT,
    });
    return feed ? view(feed) : NONE;
  }

  async issue(body: IssueCalendarFeedRequest): Promise<IssuedCalendarFeed> {
    const userId = this.userId();
    const officeId = this.officeId();
    const token = newOpaqueToken();
    const options = {
      includeTasks: body.includeTasks ?? true,
      includeClientNames: body.includeClientNames ?? false,
    };
    const { feed, rotated } = await this.uow.run(async (tx) => {
      const existing = await tx.calendarFeed.findFirst({ where: { userId }, select: { id: true } });
      const saved = existing
        ? await tx.calendarFeed.update({
            where: { id: existing.id },
            data: {
              tokenHash: hashOpaqueToken(token),
              ...options,
              fetchCount: 0,
              lastFetchedAt: null,
            },
            select: FEED_SELECT,
          })
        : await tx.calendarFeed.create({
            data: { officeId, userId, tokenHash: hashOpaqueToken(token), ...options },
            select: FEED_SELECT,
          });
      await this.audit.log(tx, {
        entityType: 'CalendarFeed',
        entityId: saved.id,
        action: existing ? 'UPDATE' : 'CREATE',
        newValues: { ...options, ...(existing ? { linkRotated: true } : {}) },
      });
      return { feed: saved, rotated: Boolean(existing) };
    });
    if (rotated) await this.cache.drop(officeId, feed.id);
    return { ...view(feed), path: feedPath(token) };
  }

  async update(body: UpdateCalendarFeedRequest): Promise<CalendarFeed> {
    const userId = this.userId();
    const feed = await this.uow.run(async (tx) => {
      const existing = await tx.calendarFeed.findFirst({
        where: { userId },
        select: { id: true, includeTasks: true, includeClientNames: true },
      });
      if (!existing) throw new ResourceNotFoundException();
      const saved = await tx.calendarFeed.update({
        where: { id: existing.id },
        data: body,
        select: FEED_SELECT,
      });
      await this.audit.log(tx, {
        entityType: 'CalendarFeed',
        entityId: existing.id,
        action: 'UPDATE',
        oldValues: {
          includeTasks: existing.includeTasks,
          includeClientNames: existing.includeClientNames,
        },
        newValues: body,
      });
      return saved;
    });
    await this.cache.drop(this.officeId(), feed.id);
    return view(feed);
  }

  /** Idempotent: without a feed there is nothing to revoke. */
  async revoke(): Promise<void> {
    const userId = this.userId();
    const removed = await this.uow.run(async (tx) => {
      const existing = await tx.calendarFeed.findFirst({ where: { userId }, select: { id: true } });
      if (!existing) return null;
      await tx.calendarFeed.delete({ where: { id: existing.id } });
      await this.audit.log(tx, {
        entityType: 'CalendarFeed',
        entityId: existing.id,
        action: 'DELETE',
      });
      return existing.id;
    });
    if (removed) await this.cache.drop(this.officeId(), removed);
  }

  private userId(): UserId {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No caller in the request context');
    return userId;
  }

  private officeId(): OfficeId {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }
}

function view(feed: FeedRow): CalendarFeed {
  return {
    active: true,
    includeTasks: feed.includeTasks,
    includeClientNames: feed.includeClientNames,
    createdAt: feed.createdAt.toISOString(),
    lastFetchedAt: feed.lastFetchedAt?.toISOString() ?? null,
  };
}
