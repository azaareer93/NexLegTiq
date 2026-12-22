import { Injectable } from '@nestjs/common';
import { permissionsFor } from '@nexlegtiq/shared-types';
import type { OfficeId, UserId } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';

import { CalendarFeedCache } from './calendar-feed-cache';
import { FEED_COPY } from './calendar-feed-copy';
import { sessionEvent, taskEvent } from './feed-events';
import type { FeedOptions } from './feed-events';
import { writeCalendar } from './ics-writer';
import { AuditService } from '../../common/audit/audit.service';
import { hashOpaqueToken } from '../../common/auth/opaque-token';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { assignedFilesWhere } from '../../common/rbac/case-scope';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import type { Role, UiLanguage } from '../../generated/prisma/enums';
import { CaseAccessService } from '../legal-files/case-access.service';

/** `newOpaqueToken()`: 32 bytes in base64url. Anything else is a 404 without a database lookup. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DAY_MS = 86_400_000;
/** The window a subscription holds: a month back (recent hearings stay visible) and a year ahead. */
const PAST_DAYS = 30;
const FUTURE_DAYS = 365;
const MAX_SESSIONS = 1000;
const MAX_TASKS = 500;

interface FeedOwner {
  readonly id: string;
  readonly officeId: OfficeId;
  readonly userId: UserId;
  readonly includeTasks: boolean;
  readonly includeClientNames: boolean;
  readonly fetchCount: number;
  readonly role: Role;
  readonly language: UiLanguage;
  readonly timezone: string;
}

/**
 * Serves `GET /ics/<token>.ics` (MVP-200, D-286). The token is the only credential: it is looked up by its hash, then the
 * feed is read in the owner's office with the owner's role, so it shows exactly the hearings and tasks the owner would
 * see now (D-051). An unknown or revoked token, a deactivated user and a suspended or purged office are all 404. A built
 * feed is cached for 10 minutes; every fetch is counted on the feed and audited once a day, not per poll.
 */
@Injectable()
export class CalendarFeedReader {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly files: CaseAccessService,
    private readonly cache: CalendarFeedCache,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CalendarFeedReader.name);
  }

  async read(rawToken: string): Promise<string> {
    const owner = await this.owner(rawToken.replace(/\.ics$/i, ''));
    // The caller is the feed's owner from here on: the tenant extension, case scope and audit read these.
    this.cls.set('officeId', owner.officeId);
    this.cls.set('userId', owner.userId);
    this.cls.set('realm', 'OFFICE');
    this.cls.set('role', owner.role);
    this.cls.set('permissions', permissionsFor(owner.role));
    await this.recordFetch(owner);
    const cached = await this.cache.get(owner.officeId, owner.id);
    if (cached !== null) return cached;
    const body = await this.build(owner);
    await this.cache.set(owner.officeId, owner.id, body);
    return body;
  }

  private async owner(token: string): Promise<FeedOwner> {
    if (!TOKEN.test(token)) throw new ResourceNotFoundException();
    // unscoped: the token is the credential and the office is unknown until this lookup finds its feed.
    const feed = await this.prisma.unscoped().calendarFeed.findUnique({
      where: { tokenHash: hashOpaqueToken(token) },
      select: {
        id: true,
        officeId: true,
        userId: true,
        includeTasks: true,
        includeClientNames: true,
        fetchCount: true,
        user: {
          select: {
            isActive: true,
            role: true,
            uiLanguage: true,
            office: { select: { isActive: true, purgedAt: true, timezone: true } },
          },
        },
      },
    });
    const { user } = feed ?? {};
    if (!feed || !user?.isActive || !user.office.isActive || user.office.purgedAt) {
      throw new ResourceNotFoundException();
    }
    return {
      id: feed.id,
      officeId: feed.officeId as OfficeId,
      userId: feed.userId as UserId,
      includeTasks: feed.includeTasks,
      includeClientNames: feed.includeClientNames,
      fetchCount: feed.fetchCount,
      role: user.role,
      language: user.uiLanguage,
      timezone: user.office.timezone,
    };
  }

  /** Counts the fetch on the feed and writes one VIEW audit row per feed and UTC day. A failure never fails the feed. */
  private async recordFetch(owner: FeedOwner): Promise<void> {
    try {
      const now = new Date();
      const dayStart = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      await this.prisma.db.calendarFeed.update({
        where: { id: owner.id },
        data: { fetchCount: { increment: 1 }, lastFetchedAt: now },
      });
      const audited = await this.prisma.db.auditLog.findFirst({
        where: {
          entityType: 'CalendarFeed',
          entityId: owner.id,
          action: 'VIEW',
          occurredAt: { gte: dayStart },
        },
        select: { id: true },
      });
      if (!audited) {
        await this.audit.log(this.prisma.db, {
          entityType: 'CalendarFeed',
          entityId: owner.id,
          action: 'VIEW',
          newValues: { fetchesSinceIssued: owner.fetchCount + 1 },
        });
      }
    } catch (error) {
      this.logger.error({ err: error, feedId: owner.id }, 'Could not record a calendar feed fetch');
    }
  }

  private async build(owner: FeedOwner): Promise<string> {
    const now = Date.now();
    const from = new Date(now - PAST_DAYS * DAY_MS);
    const to = new Date(now + FUTURE_DAYS * DAY_MS);
    // Throws (no case permission at all) → the same 404 as an unknown token.
    const visible = (() => {
      try {
        return this.files.visibleWhere();
      } catch {
        throw new ResourceNotFoundException();
      }
    })();
    const options: FeedOptions = {
      language: owner.language,
      includeClientNames: owner.includeClientNames,
      appUrl: this.config.mail.officeAppUrl,
    };
    const [sessions, tasks] = await Promise.all([
      this.prisma.db.session.findMany({
        where: {
          AND: [
            { file: { is: visible } },
            { isCancelled: false, startsAt: { gte: from, lt: to } },
            // "My" hearings: the ones I attend and those on files assigned to me (D-286).
            {
              OR: [
                { attendingLawyerId: owner.userId },
                { file: { is: assignedFilesWhere(owner.userId) } },
              ],
            },
          ],
        },
        select: {
          id: true,
          sessionType: true,
          startsAt: true,
          endsAt: true,
          courtRoom: true,
          updatedAt: true,
          court: { select: { nameAr: true, nameEn: true, city: true } },
          file: {
            select: {
              id: true,
              fileNumber: true,
              title: true,
              // The primary client only for a user who opted in to client names (none read otherwise).
              clients: {
                where: { isPrimary: true },
                take: owner.includeClientNames ? 1 : 0,
                select: { client: { select: { displayName: true } } },
              },
            },
          },
        },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        take: MAX_SESSIONS,
      }),
      owner.includeTasks
        ? this.prisma.db.task.findMany({
            where: {
              assignedToId: owner.userId,
              status: { not: 'DONE' },
              dueDate: { gte: from, lt: to },
              OR: [{ fileId: null }, { file: { is: visible } }],
            },
            select: {
              id: true,
              title: true,
              dueDate: true,
              updatedAt: true,
              file: { select: { id: true, fileNumber: true } },
            },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            take: MAX_TASKS,
          })
        : Promise.resolve([]),
    ]);
    return writeCalendar({
      name: FEED_COPY[owner.language].calendarName,
      timezone: owner.timezone,
      events: [
        ...sessions.map((row) => sessionEvent(row, options)),
        // dueDate is non-null by the where clause.
        ...tasks.map((row) => taskEvent({ ...row, dueDate: row.dueDate ?? from }, options)),
      ],
    });
  }
}
