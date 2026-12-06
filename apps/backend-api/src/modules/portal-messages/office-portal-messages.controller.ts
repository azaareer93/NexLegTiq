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
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  OfficePortalConversationSchema,
  PortalMessageQuerySchema,
  PortalMessageSchema,
  PortalReadResultSchema,
  PortalThreadSummarySchema,
  SendPortalMessageSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  OfficePortalConversation,
  PortalMessage,
  PortalMessageQuery,
  PortalReadResult,
  PortalThreadSummary,
  SendPortalMessageRequest,
} from '@nexlegtiq/shared-contracts';

import { OfficePortalMessagesService } from './office-portal-messages.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequirePermissions } from '../../common/rbac/permissions.decorator';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/**
 * A file's conversations with its clients on the portal (MVP-202, D-280). `message:portal` plus seeing the file; another
 * file's or office's thread is 404. Never shown on the portal beyond the client's own conversation.
 */
@ApiTags('cases')
@ApiBearerAuth('JWT')
@Controller('cases/:id/portal-threads')
@RequirePermissions('message:portal')
export class OfficePortalMessagesController {
  constructor(private readonly messages: OfficePortalMessagesService) {}

  @Get()
  @ApiOperation({ summary: "The file's portal conversations, latest first, with unread counts" })
  @ApiZodResponse(HttpStatus.OK, PortalThreadSummarySchema.array())
  threads(@Param('id', uuid) fileId: string): Promise<PortalThreadSummary[]> {
    return this.messages.threads(fileId);
  }

  @Get(':threadId/messages')
  @ApiOperation({ summary: 'One conversation, newest first, by cursor' })
  @ApiZodResponse(HttpStatus.OK, OfficePortalConversationSchema)
  conversation(
    @Param('id', uuid) fileId: string,
    @Param('threadId', uuid) threadId: string,
    @Query(new ZodValidationPipe(PortalMessageQuerySchema)) query: PortalMessageQuery,
  ): Promise<OfficePortalConversation> {
    return this.messages.conversation(fileId, threadId, query);
  }

  @Post(':threadId/messages')
  @ApiOperation({ summary: 'Answer the client (open thread, file not archived)' })
  @ApiZodBody(SendPortalMessageSchema)
  @ApiZodResponse(HttpStatus.CREATED, PortalMessageSchema)
  send(
    @Param('id', uuid) fileId: string,
    @Param('threadId', uuid) threadId: string,
    @Body(new ZodValidationPipe(SendPortalMessageSchema)) body: SendPortalMessageRequest,
  ): Promise<PortalMessage> {
    return this.messages.send(fileId, threadId, body.body);
  }

  @Post(':threadId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Mark the client's messages read" })
  @ApiZodResponse(HttpStatus.OK, PortalReadResultSchema)
  read(
    @Param('id', uuid) fileId: string,
    @Param('threadId', uuid) threadId: string,
  ): Promise<PortalReadResult> {
    return this.messages.read(fileId, threadId);
  }

  @Post(':threadId/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Close the conversation (read-only) once the file is closed (else 422 BIZ-031)',
  })
  @ApiZodResponse(HttpStatus.OK, PortalThreadSummarySchema)
  close(
    @Param('id', uuid) fileId: string,
    @Param('threadId', uuid) threadId: string,
  ): Promise<PortalThreadSummary> {
    return this.messages.close(fileId, threadId);
  }

  @Post(':threadId/reopen')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen the conversation while the file is open again' })
  @ApiZodResponse(HttpStatus.OK, PortalThreadSummarySchema)
  reopen(
    @Param('id', uuid) fileId: string,
    @Param('threadId', uuid) threadId: string,
  ): Promise<PortalThreadSummary> {
    return this.messages.reopen(fileId, threadId);
  }
}
