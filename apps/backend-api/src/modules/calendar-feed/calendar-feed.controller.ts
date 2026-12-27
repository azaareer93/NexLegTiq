import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CalendarFeedSchema,
  IssueCalendarFeedSchema,
  IssuedCalendarFeedSchema,
  UpdateCalendarFeedSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  CalendarFeed,
  IssueCalendarFeedRequest,
  IssuedCalendarFeed,
  UpdateCalendarFeedRequest,
} from '@nexlegtiq/shared-contracts';

import { CalendarFeedService } from './calendar-feed.service';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequireAnyPermission } from '../../common/rbac/permissions.decorator';
import { AllowWhenReadOnly } from '../subscriptions/subscription.decorators';

/**
 * The signed-in user's calendar subscription (MVP-200, D-286). Anyone who sees cases may subscribe to their own
 * hearings. Changes stay possible while the office is read-only: the feed is the caller's own account setting, and
 * revoking a link must always work.
 */
@ApiTags('users')
@ApiBearerAuth('JWT')
@RequireAnyPermission('view:all:cases', 'view:assigned:cases')
@Controller('users/me/calendar-feed')
export class CalendarFeedController {
  constructor(private readonly feeds: CalendarFeedService) {}

  @Get()
  @ApiOperation({
    summary: 'My calendar subscription: whether one is active and its options (never the link)',
  })
  @ApiZodResponse(HttpStatus.OK, CalendarFeedSchema)
  get(): Promise<CalendarFeed> {
    return this.feeds.get();
  }

  @Post()
  @AllowWhenReadOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Issue a new private feed link (shown only now); an existing link stops working at once',
  })
  @ApiZodBody(IssueCalendarFeedSchema)
  @ApiZodResponse(HttpStatus.CREATED, IssuedCalendarFeedSchema)
  issue(
    @Body(new ZodValidationPipe(IssueCalendarFeedSchema)) body: IssueCalendarFeedRequest,
  ): Promise<IssuedCalendarFeed> {
    return this.feeds.issue(body);
  }

  @Patch()
  @AllowWhenReadOnly()
  @ApiOperation({
    summary: "Change what the feed holds (404 without a feed); the link doesn't change",
  })
  @ApiZodBody(UpdateCalendarFeedSchema)
  @ApiZodResponse(HttpStatus.OK, CalendarFeedSchema)
  update(
    @Body(new ZodValidationPipe(UpdateCalendarFeedSchema)) body: UpdateCalendarFeedRequest,
  ): Promise<CalendarFeed> {
    return this.feeds.update(body);
  }

  @Delete()
  @AllowWhenReadOnly()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke the feed: its link answers 404 from now on' })
  async revoke(): Promise<void> {
    await this.feeds.revoke();
  }
}
