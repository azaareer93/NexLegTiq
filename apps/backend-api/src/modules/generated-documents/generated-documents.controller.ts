import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  GenerateDocumentPreviewSchema,
  GenerateDocumentSchema,
  GeneratedDocumentPreviewSchema,
  GeneratedDocumentSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  GenerateDocumentPreviewRequest,
  GenerateDocumentRequest,
  GeneratedDocument,
  GeneratedDocumentPreview,
} from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';

import { GeneratedDocumentsService } from './generated-documents.service';
import { clientFromRequest } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequirePermissions } from '../../common/rbac/permissions.decorator';

/** A malformed id is the same 404 as an unknown one (D-019). */
const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/** Documents generated from a template into a file (api-conventions.md#documents, MVP-189, D-283). */
@ApiTags('documents')
@ApiBearerAuth('JWT')
@Controller('cases/:id/generated-documents')
@RequirePermissions('upload:document')
export class GeneratedDocumentsController {
  constructor(
    private readonly generated: GeneratedDocumentsService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'The template filled from the file, with the merge fields that still have no value',
  })
  @ApiZodBody(GenerateDocumentPreviewSchema)
  @ApiZodResponse(HttpStatus.OK, GeneratedDocumentPreviewSchema)
  preview(
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(GenerateDocumentPreviewSchema))
    body: GenerateDocumentPreviewRequest,
  ): Promise<GeneratedDocumentPreview> {
    return this.generated.preview(fileId, body);
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Generate a PDF or DOCX from a template into the file: 202 with the job, which stores the document (version 1)',
  })
  @ApiZodBody(GenerateDocumentSchema)
  @ApiZodResponse(HttpStatus.ACCEPTED, GeneratedDocumentSchema)
  generate(
    @Req() req: Request,
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(GenerateDocumentSchema)) body: GenerateDocumentRequest,
  ): Promise<GeneratedDocument> {
    return this.generated.generate(
      fileId,
      body,
      clientFromRequest(req, this.cls.isActive() ? this.cls.getId() : null),
    );
  }

  @Get(':jobId')
  @ApiOperation({
    summary: 'A generation job: QUEUED, then READY with its document or FAILED with a code',
  })
  @ApiZodResponse(HttpStatus.OK, GeneratedDocumentSchema)
  get(
    @Param('id', uuid) fileId: string,
    @Param('jobId', uuid) id: string,
  ): Promise<GeneratedDocument> {
    return this.generated.get(fileId, id);
  }
}
