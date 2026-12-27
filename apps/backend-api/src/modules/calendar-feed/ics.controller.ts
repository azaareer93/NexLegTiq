import { Controller, Get, Header, Param } from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { CalendarFeedReader } from './calendar-feed-reader';
import { Public } from '../../common/auth/public.decorator';
import { RawResponse } from '../../common/http/envelope.interceptor';

/**
 * The calendar feed itself (MVP-200, D-286), polled by Google, Outlook and Apple calendars. No session or header can be
 * sent by those clients, so the secret token in the path is the credential; an unusable token is 404 like any unknown
 * resource. Rate-limited per address (calendar apps poll hourly at most); the body is cached by the reader.
 */
@ApiTags('calendar')
@Public()
@Controller('ics')
export class IcsController {
  constructor(private readonly reader: CalendarFeedReader) {}

  @Get(':token')
  @RawResponse()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'inline; filename="nexlegtiq.ics"')
  @Header('Cache-Control', 'private, max-age=300')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @ApiOperation({
    summary: 'A private iCal feed (RFC 5545) of the token owner’s hearings and task due dates',
  })
  @ApiProduces('text/calendar')
  feed(@Param('token') token: string): Promise<string> {
    return this.reader.read(token);
  }
}
