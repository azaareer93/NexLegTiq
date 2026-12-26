import { randomUUID } from 'node:crypto';

import type { TenantResource } from './tenant-isolation.matrix';
import { hashOpaqueToken } from '../common/auth/opaque-token';

/** The user's calendar subscription (D-286); its HTTP isolation (own feed only, token per office) is in calendar-feed.int.spec.ts. */
export const CALENDAR_FEED_RESOURCES: readonly TenantResource[] = [
  {
    model: 'CalendarFeed',
    create: (db, { officeId, userId }) =>
      db.calendarFeed.create({
        data: { officeId, userId, tokenHash: hashOpaqueToken(randomUUID()) },
      }),
    update: { includeTasks: false },
  },
];
