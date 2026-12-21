import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  PortalConversationSchema,
  PortalMessageQuerySchema,
  PortalMessageSchema,
  PortalReadResultSchema,
  PortalUnreadCountSchema,
  SendPortalMessageSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  PortalConversation,
  PortalMessage,
  PortalMessageQuery,
  PortalReadResult,
  PortalUnreadCount,
  SendPortalMessageRequest,
} from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';

import { PortalMessagesService } from './portal-messages.service';
import { Public } from '../../common/auth/public.decorator';
import { clientFromRequest } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { PortalAuthGuard, PortalRealmGuard } from '../portal-auth/portal-guards';

type PortalRequest = Request & { clientUserId?: string };
const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/** The client's conversation with the office on each of its files (MVP-202, D-280), on the portal realm. */
@ApiTags('portal')
@ApiBearerAuth('JWT')
@Public()
@UseGuards(PortalRealmGuard, PortalAuthGuard)
@Controller('portal')
export class PortalMessagesController {
  constructor(
    private readonly messages: PortalMessagesService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  @Get('files/:id/messages')
  @ApiOperation({
    summary:
      "The client's conversation on the file, newest first (thread null before the first message)",
  })
  @ApiZodResponse(HttpStatus.OK, PortalConversationSchema)
  conversation(
    @Param('id', uuid) fileId: string,
    @Query(new ZodValidationPipe(PortalMessageQuerySchema)) query: PortalMessageQuery,
    @Req() req: PortalRequest,
  ): Promise<PortalConversation> {
    return this.messages.conversation(this.account(req), fileId, query);
  }

  @Post('files/:id/messages')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Send a message to the office about the file (plain text, at most 4000 characters)',
  })
  @ApiZodBody(SendPortalMessageSchema)
  @ApiZodResponse(HttpStatus.CREATED, PortalMessageSchema)
  send(
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(SendPortalMessageSchema)) body: SendPortalMessageRequest,
    @Req() req: PortalRequest,
  ): Promise<PortalMessage> {
    return this.messages.send(this.account(req), fileId, body.body, this.client(req));
  }

  @Post('files/:id/messages/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Mark the office's messages on the file read" })
  @ApiZodResponse(HttpStatus.OK, PortalReadResultSchema)
  read(@Param('id', uuid) fileId: string, @Req() req: PortalRequest): Promise<PortalReadResult> {
    return this.messages.read(this.account(req), fileId);
  }

  @Get('messages/unread-count')
  @ApiOperation({ summary: 'Office messages the client has not read yet, over all its files' })
  @ApiZodResponse(HttpStatus.OK, PortalUnreadCountSchema)
  unreadCount(@Req() req: PortalRequest): Promise<PortalUnreadCount> {
    return this.messages.unreadCount(this.account(req));
  }

  private client(req: Request) {
    return clientFromRequest(req, this.cls.isActive() ? this.cls.getId() : null);
  }

  private account(req: PortalRequest): string {
    // PortalAuthGuard always sets it; its absence is a wiring error (500), never a lookup of an empty id.
    if (!req.clientUserId) throw new Error('PortalAuthGuard did not run');
    return req.clientUserId;
  }
}
