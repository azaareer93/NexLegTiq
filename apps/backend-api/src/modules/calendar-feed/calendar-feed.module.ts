import { Module } from '@nestjs/common';

import { CalendarFeedCache } from './calendar-feed-cache';
import { CalendarFeedReader } from './calendar-feed-reader';
import { CalendarFeedController } from './calendar-feed.controller';
import { CalendarFeedService } from './calendar-feed.service';
import { IcsController } from './ics.controller';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/** Private iCal subscriptions (MVP-200, D-286): the user's settings and the public, token-addressed feed. */
@Module({
  imports: [LegalFilesModule],
  controllers: [CalendarFeedController, IcsController],
  providers: [CalendarFeedService, CalendarFeedReader, CalendarFeedCache],
})
export class CalendarFeedModule {}
