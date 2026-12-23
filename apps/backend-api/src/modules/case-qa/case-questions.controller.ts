import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AiJobAcceptedSchema,
  AskCaseQuestionSchema,
  CaseAnswerSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiJobAccepted,
  AskCaseQuestionRequest,
  CaseAnswer,
} from '@nexlegtiq/shared-contracts';

import { CaseQuestionsService } from './case-questions.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequirePermissions } from '../../common/rbac/permissions.decorator';

/** A malformed id is the same 404 as an unknown one (D-019). */
const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/** Questions about a file, answered from its documents (D-290): followed through `GET /jobs/:id` or `ai.job.completed`. */
@ApiTags('ai')
@ApiBearerAuth('JWT')
@Controller('cases/:id/questions')
export class CaseQuestionsController {
  constructor(private readonly questions: CaseQuestionsService) {}

  @Post()
  @HttpCode(202)
  @RequirePermissions('use:ai')
  // Each request queues paid model calls.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Ask about a file: 202 with the job; only documents the caller may see are searched (none indexed → 422 BIZ-034, AI off → 403 AI-005, quota → 403 AUTH-103)',
  })
  @ApiZodBody(AskCaseQuestionSchema)
  @ApiZodResponse(202, AiJobAcceptedSchema)
  ask(
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(AskCaseQuestionSchema)) body: AskCaseQuestionRequest,
  ): Promise<AiJobAccepted> {
    return this.questions.ask(fileId, body);
  }

  @Get(':jobId')
  @RequirePermissions('use:ai')
  @ApiOperation({
    summary:
      "The answer of the caller's own question, kept 24 h (else 404), with its checked citations",
  })
  @ApiZodResponse(200, CaseAnswerSchema)
  answer(
    @Param('id', uuid) fileId: string,
    @Param('jobId', uuid) jobId: string,
  ): Promise<CaseAnswer> {
    return this.questions.answer(fileId, jobId);
  }
}
