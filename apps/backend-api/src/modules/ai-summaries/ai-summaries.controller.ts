import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AiFeedbackCreatedSchema,
  AiFeedbackSchema,
  AiJobAcceptedSchema,
  AiSummaryListItemSchema,
  AiSummaryQuerySchema,
  AiSummarySchema,
  CreateAiSummarySchema,
  CreateTasksFromSummarySchema,
  TaskSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiFeedbackCreated,
  AiFeedbackRequest,
  AiJobAccepted,
  AiSummary,
  AiSummaryListItem,
  AiSummaryQuery,
  CreateAiSummaryRequest,
  CreateTasksFromSummaryRequest,
  Task,
} from '@nexlegtiq/shared-contracts';
import type { Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';

import { AiSummariesService } from './ai-summaries.service';
import { clientFromRequest } from '../../common/context/client-info';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequirePermissions } from '../../common/rbac/permissions.decorator';

const summaryId = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/**
 * AI summaries of documents (D-148), session minutes (D-179) and voice note transcripts (D-299): asked for here,
 * followed through `GET /jobs/:id` or the realtime events.
 */
@ApiTags('ai')
@ApiBearerAuth('JWT')
@Controller('ai/summaries')
export class AiSummariesController {
  constructor(
    private readonly summaries: AiSummariesService,
    private readonly cls: ClsService,
  ) {}

  @Post()
  @RequirePermissions('use:ai')
  // Each request may queue paid model calls (D-148).
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      "Summarise a document, a session's minutes or a voice note's transcript (its suggested tasks): 200 with the stored summary, else 202 with the job (not READY → 422 BIZ-015, quarantined → 422 STO-004, no text or transcript → 422 BIZ-020, confidential voice note → 422 BIZ-036, AI off → 403 AI-005)",
  })
  @ApiZodBody(CreateAiSummarySchema)
  @ApiZodResponse(200, AiSummarySchema)
  @ApiZodResponse(202, AiJobAcceptedSchema)
  async create(
    @Body(new ZodValidationPipe(CreateAiSummarySchema)) body: CreateAiSummaryRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AiSummary | AiJobAccepted> {
    const answer = await this.summaries.request(body);
    res.status(answer.status);
    return answer.status === 200 ? answer.summary : answer.accepted;
  }

  @Get()
  @RequirePermissions('use:ai')
  @ApiOperation({
    summary:
      "The latest summary per language of a document's current version (?sourceType&sourceId), or with the document of each, for every document of a file (?fileId)",
  })
  @ApiZodResponse(200, AiSummaryListItemSchema.array())
  list(
    @Query(new ZodValidationPipe(AiSummaryQuerySchema)) query: AiSummaryQuery,
  ): Promise<AiSummary[] | AiSummaryListItem[]> {
    return this.summaries.list(query);
  }

  @Post(':id/feedback')
  @RequirePermissions('use:ai')
  @ApiOperation({ summary: 'Say why a summary was not good (404 unless its document is visible)' })
  @ApiZodBody(AiFeedbackSchema)
  @ApiZodResponse(201, AiFeedbackCreatedSchema)
  feedback(
    @Param('id', summaryId) id: string,
    @Body(new ZodValidationPipe(AiFeedbackSchema)) body: AiFeedbackRequest,
  ): Promise<AiFeedbackCreated> {
    return this.summaries.feedback(id, body);
  }

  @Post(':id/create-tasks')
  @RequirePermissions('create:task')
  @ApiOperation({
    summary:
      'Turn the next steps picked from a session or voice note summary into tasks (all or none; 404 unless the session or note is visible, someone else as assignee needs assign:task)',
  })
  @ApiZodBody(CreateTasksFromSummarySchema)
  @ApiZodResponse(201, TaskSchema.array())
  createTasks(
    @Param('id', summaryId) id: string,
    @Body(new ZodValidationPipe(CreateTasksFromSummarySchema)) body: CreateTasksFromSummaryRequest,
    @Req() req: Request,
  ): Promise<Task[]> {
    return this.summaries.createTasks(
      id,
      body,
      clientFromRequest(req, this.cls.isActive() ? this.cls.getId() : null),
    );
  }
}
