import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AiJobAcceptedSchema,
  CreateEvidenceSuggestionsSchema,
  CreateFileClaimSchema,
  DecideEvidenceSuggestionSchema,
  EvidenceSuggestionSchema,
  FileClaimSchema,
  UpdateFileClaimSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiJobAccepted,
  CreateEvidenceSuggestionsRequest,
  CreateFileClaimRequest,
  DecideEvidenceSuggestionRequest,
  EvidenceSuggestion,
  FileClaim,
  UpdateFileClaimRequest,
} from '@nexlegtiq/shared-contracts';

import { EvidenceSuggestionsService } from './evidence-suggestions.service';
import { FileClaimsService } from './file-claims.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequireAnyPermission, RequirePermissions } from '../../common/rbac/permissions.decorator';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });
const VIEW = ['view:all:cases', 'view:assigned:cases'] as const;
const EDIT = ['edit:any:case', 'edit:assigned:case'] as const;

/** A file's claims and defences (D-281): what evidence suggestions are about. Never shown on the client portal. */
@ApiTags('cases')
@ApiBearerAuth('JWT')
@Controller('cases/:id/claims')
export class FileClaimsController {
  constructor(private readonly claims: FileClaimsService) {}

  @Get()
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: "A file's claims and defences, oldest first (at most 30)" })
  @ApiZodResponse(HttpStatus.OK, FileClaimSchema.array())
  list(@Param('id', uuid) fileId: string): Promise<FileClaim[]> {
    return this.claims.list(fileId);
  }

  @Post()
  @RequireAnyPermission(...EDIT)
  @ApiOperation({
    summary: 'Add a claim or defence (the 31st → 400 VAL-001; archived file → 422 BIZ-007)',
  })
  @ApiZodBody(CreateFileClaimSchema)
  @ApiZodResponse(HttpStatus.CREATED, FileClaimSchema)
  create(
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(CreateFileClaimSchema)) body: CreateFileClaimRequest,
  ): Promise<FileClaim> {
    return this.claims.create(fileId, body);
  }

  @Patch(':claimId')
  @RequireAnyPermission(...EDIT)
  @ApiZodBody(UpdateFileClaimSchema)
  @ApiZodResponse(HttpStatus.OK, FileClaimSchema)
  update(
    @Param('id', uuid) fileId: string,
    @Param('claimId', uuid) claimId: string,
    @Body(new ZodValidationPipe(UpdateFileClaimSchema)) body: UpdateFileClaimRequest,
  ): Promise<FileClaim> {
    return this.claims.update(fileId, claimId, body);
  }

  @Delete(':claimId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Delete a claim and its evidence suggestions' })
  @ApiNoContentResponse()
  remove(
    @Param('id', uuid) fileId: string,
    @Param('claimId', uuid) claimId: string,
  ): Promise<void> {
    return this.claims.remove(fileId, claimId);
  }
}

/** AI evidence suggestions of a file (D-281): asked here, followed through `GET /jobs/:id` or `ai.job.completed`. */
@ApiTags('ai')
@ApiBearerAuth('JWT')
@Controller('cases/:id/evidence-suggestions')
export class EvidenceSuggestionsController {
  constructor(private readonly suggestions: EvidenceSuggestionsService) {}

  @Post()
  @RequirePermissions('use:ai')
  // Each request queues a paid model call.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      "Map the documents the caller may see to the file's claims: 202 with the job (no claims → 400 VAL-001, no document with text → 422 BIZ-020, AI off → 403 AI-005)",
  })
  @ApiZodBody(CreateEvidenceSuggestionsSchema)
  @ApiZodResponse(HttpStatus.ACCEPTED, AiJobAcceptedSchema)
  @HttpCode(HttpStatus.ACCEPTED)
  create(
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(CreateEvidenceSuggestionsSchema))
    body: CreateEvidenceSuggestionsRequest,
  ): Promise<AiJobAccepted> {
    return this.suggestions.request(fileId, body);
  }

  @Get()
  @RequirePermissions('use:ai')
  @ApiOperation({
    summary: "The file's suggestions per claim (a support only with a document the caller may see)",
  })
  @ApiZodResponse(HttpStatus.OK, EvidenceSuggestionSchema.array())
  list(@Param('id', uuid) fileId: string): Promise<EvidenceSuggestion[]> {
    return this.suggestions.list(fileId);
  }

  @Patch(':suggestionId')
  @RequireAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Accept or reject a suggestion (edit rights on the file)' })
  @ApiZodBody(DecideEvidenceSuggestionSchema)
  @ApiZodResponse(HttpStatus.OK, EvidenceSuggestionSchema)
  decide(
    @Param('id', uuid) fileId: string,
    @Param('suggestionId', uuid) suggestionId: string,
    @Body(new ZodValidationPipe(DecideEvidenceSuggestionSchema))
    body: DecideEvidenceSuggestionRequest,
  ): Promise<EvidenceSuggestion> {
    return this.suggestions.decide(fileId, suggestionId, body);
  }
}
