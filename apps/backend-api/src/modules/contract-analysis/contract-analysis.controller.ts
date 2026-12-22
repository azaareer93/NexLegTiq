import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AiJobAcceptedSchema,
  ContractAnalysisSchema,
  CreateContractAnalysisSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiJobAccepted,
  ContractAnalysis,
  CreateContractAnalysisRequest,
} from '@nexlegtiq/shared-contracts';
import type { Response } from 'express';

import { ContractAnalysisService } from './contract-analysis.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequirePermissions } from '../../common/rbac/permissions.decorator';

const documentId = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/** AI contract analysis of a document (D-282): asked for here, followed through `GET /jobs/:id`. */
@ApiTags('ai')
@ApiBearerAuth('JWT')
@Controller('documents/:id/contract-analysis')
export class ContractAnalysisController {
  constructor(private readonly analyses: ContractAnalysisService) {}

  @Post()
  @RequirePermissions('use:ai')
  // Each request may queue paid model calls.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      "Analyse a contract against its file's jurisdiction: 200 with the stored analysis of its current version, else 202 with the job (not READY → 422 BIZ-015, quarantined → 422 STO-004, no text → 422 BIZ-020, AI off → 403 AI-005, quota → 403 AUTH-103)",
  })
  @ApiZodBody(CreateContractAnalysisSchema)
  @ApiZodResponse(200, ContractAnalysisSchema)
  @ApiZodResponse(202, AiJobAcceptedSchema)
  async create(
    @Param('id', documentId) id: string,
    @Body(new ZodValidationPipe(CreateContractAnalysisSchema)) body: CreateContractAnalysisRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ContractAnalysis | AiJobAccepted> {
    const answer = await this.analyses.request(id, body);
    res.status(answer.status);
    return answer.status === 200 ? answer.analysis : answer.accepted;
  }

  @Get()
  @RequirePermissions('use:ai')
  @ApiOperation({ summary: "The latest analysis per language of a document's current version" })
  @ApiZodResponse(200, ContractAnalysisSchema.array())
  list(@Param('id', documentId) id: string): Promise<ContractAnalysis[]> {
    return this.analyses.latest(id);
  }
}
