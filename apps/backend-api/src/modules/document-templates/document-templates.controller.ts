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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CreateDocumentTemplateSchema,
  DocumentTemplateQuerySchema,
  DocumentTemplateSchema,
  DocumentTemplateSummarySchema,
  DuplicateDocumentTemplateSchema,
  UpdateDocumentTemplateSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  CreateDocumentTemplateRequest,
  DocumentTemplate,
  DocumentTemplateQuery,
  DocumentTemplateSummary,
  DuplicateDocumentTemplateRequest,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';
import type { Permission } from '@nexlegtiq/shared-types';

import { DocumentTemplatesService } from './document-templates.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import type { PaginatedResult } from '../../common/http/paginated-result';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodQuery, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequireAnyPermission, RequirePermissions } from '../../common/rbac/permissions.decorator';

/** A malformed id is the same 404 as an unknown one (D-019). */
const uuid = () => new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });

/**
 * The matrix has no template permission (D-272): whoever sees files uses templates; the office manager and senior
 * lawyers (`edit:any:case`) manage the office's own.
 */
const READ_TEMPLATES = [
  'view:all:cases',
  'view:assigned:cases',
] as const satisfies readonly Permission[];
const MANAGE_TEMPLATES = 'edit:any:case' satisfies Permission;

/** Document templates (api-conventions.md#templates, MVP-188, D-272): platform templates read-only, the office's own CRUD. */
@ApiTags('templates')
@ApiBearerAuth('JWT')
@Controller('templates')
export class DocumentTemplatesController {
  constructor(private readonly templates: DocumentTemplatesService) {}

  @Get()
  @RequireAnyPermission(...READ_TEMPLATES)
  @ApiOperation({ summary: 'Platform templates and the office own, by Arabic name' })
  @ApiZodQuery(DocumentTemplateQuerySchema)
  @ApiZodResponse(HttpStatus.OK, DocumentTemplateSummarySchema, { paginated: true })
  list(
    @Query(new ZodValidationPipe(DocumentTemplateQuerySchema)) query: DocumentTemplateQuery,
  ): Promise<PaginatedResult<DocumentTemplateSummary>> {
    return this.templates.list(query);
  }

  @Get(':id')
  @RequireAnyPermission(...READ_TEMPLATES)
  @ApiOperation({ summary: 'A template with its body' })
  @ApiZodResponse(HttpStatus.OK, DocumentTemplateSchema)
  get(@Param('id', uuid()) id: string): Promise<DocumentTemplate> {
    return this.templates.get(id);
  }

  @Post()
  @RequirePermissions(MANAGE_TEMPLATES)
  @ApiOperation({
    summary: 'Add an office template (body sanitized; unknown merge field → 400 VAL-001)',
  })
  @ApiZodBody(CreateDocumentTemplateSchema)
  @ApiZodResponse(HttpStatus.CREATED, DocumentTemplateSchema)
  create(
    @Body(new ZodValidationPipe(CreateDocumentTemplateSchema)) body: CreateDocumentTemplateRequest,
  ): Promise<DocumentTemplate> {
    return this.templates.create(body);
  }

  @Post(':id/duplicate')
  @RequirePermissions(MANAGE_TEMPLATES)
  @ApiOperation({ summary: 'Copy a platform or office template into the office' })
  @ApiZodBody(DuplicateDocumentTemplateSchema)
  @ApiZodResponse(HttpStatus.CREATED, DocumentTemplateSchema)
  duplicate(
    @Param('id', uuid()) id: string,
    @Body(new ZodValidationPipe(DuplicateDocumentTemplateSchema))
    body: DuplicateDocumentTemplateRequest,
  ): Promise<DocumentTemplate> {
    return this.templates.duplicate(id, body);
  }

  @Patch(':id')
  @RequirePermissions(MANAGE_TEMPLATES)
  @ApiOperation({ summary: 'Edit an office template (a platform template → 403 AUTH-100)' })
  @ApiZodBody(UpdateDocumentTemplateSchema)
  @ApiZodResponse(HttpStatus.OK, DocumentTemplateSchema)
  update(
    @Param('id', uuid()) id: string,
    @Body(new ZodValidationPipe(UpdateDocumentTemplateSchema)) body: UpdateDocumentTemplateRequest,
  ): Promise<DocumentTemplate> {
    return this.templates.update(id, body);
  }

  @Delete(':id')
  @RequirePermissions(MANAGE_TEMPLATES)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an office template (a platform template → 403 AUTH-100)' })
  @ApiNoContentResponse({ description: 'Deleted' })
  remove(@Param('id', uuid()) id: string): Promise<void> {
    return this.templates.remove(id);
  }
}
