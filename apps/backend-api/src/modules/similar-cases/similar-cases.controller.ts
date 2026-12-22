import { Controller, Get, HttpStatus, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { SimilarCaseSchema, SimilarCasesQuerySchema } from '@nexlegtiq/shared-contracts';
import type { SimilarCase, SimilarCasesQuery } from '@nexlegtiq/shared-contracts';

import { SimilarCasesService } from './similar-cases.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodQuery, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequirePermissions } from '../../common/rbac/permissions.decorator';

/** A malformed id is the same 404 as an unknown one (D-019). */
const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/** The office's files most similar to one of its files (D-289). */
@ApiTags('ai')
@ApiBearerAuth('JWT')
@Controller('cases/:id/similar')
export class SimilarCasesController {
  constructor(private readonly similar: SimilarCasesService) {}

  @Get()
  @RequirePermissions('use:ai')
  // An exact scan of the office's vectors.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Files the caller may see, most similar first (empty while the file has no profile vector; AI off → 403 AI-005, not in the plan → AUTH-102)',
  })
  @ApiZodQuery(SimilarCasesQuerySchema)
  @ApiZodResponse(HttpStatus.OK, SimilarCaseSchema.array())
  list(
    @Param('id', uuid) fileId: string,
    @Query(new ZodValidationPipe(SimilarCasesQuerySchema)) query: SimilarCasesQuery,
  ): Promise<SimilarCase[]> {
    return this.similar.list(fileId, query);
  }
}
