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
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AdminDocumentTemplateQuerySchema,
  CreateDocumentTemplateSchema,
  DocumentTemplateSchema,
  DocumentTemplateSummarySchema,
  UpdateDocumentTemplateSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AdminDocumentTemplateQuery,
  CreateDocumentTemplateRequest,
  DocumentTemplate,
  DocumentTemplateSummary,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';

import { PlatformTemplatesService } from './platform-templates.service';
import { Public } from '../../common/auth/public.decorator';
import { clientFromRequest } from '../../common/context/client-info';
import type { ClientInfo } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import type { PaginatedResult } from '../../common/http/paginated-result';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodQuery, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { AdminAuthGuard, AdminRealmGuard } from '../platform-auth/admin-guards';

const uuid = () => new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });
const MINUTE_MS = 60_000;
type AdminRequest = Request & { platformAdminId?: string };

/** Platform realm (D-145): the platform's document templates (MVP-188, D-272). No office token reaches these routes. */
@ApiTags('admin')
@ApiBearerAuth('JWT')
@Public()
@UseGuards(AdminRealmGuard, AdminAuthGuard)
@Throttle({ default: { limit: 60, ttl: MINUTE_MS } })
@Controller('admin/templates')
export class PlatformTemplatesController {
  constructor(
    private readonly templates: PlatformTemplatesService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Platform templates, by Arabic name' })
  @ApiZodQuery(AdminDocumentTemplateQuerySchema)
  @ApiZodResponse(HttpStatus.OK, DocumentTemplateSummarySchema, { paginated: true })
  list(
    @Query(new ZodValidationPipe(AdminDocumentTemplateQuerySchema))
    query: AdminDocumentTemplateQuery,
  ): Promise<PaginatedResult<DocumentTemplateSummary>> {
    return this.templates.list(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'A platform template with its body' })
  @ApiZodResponse(HttpStatus.OK, DocumentTemplateSchema)
  get(@Param('id', uuid()) id: string): Promise<DocumentTemplate> {
    return this.templates.get(id);
  }

  @Post()
  @ApiOperation({ summary: 'Add a platform template (audited; unknown merge field → 400 VAL-001)' })
  @ApiZodBody(CreateDocumentTemplateSchema)
  @ApiZodResponse(HttpStatus.CREATED, DocumentTemplateSchema)
  create(
    @Body(new ZodValidationPipe(CreateDocumentTemplateSchema)) body: CreateDocumentTemplateRequest,
    @Req() req: AdminRequest,
  ): Promise<DocumentTemplate> {
    return this.templates.create(body, this.adminId(req), this.client(req));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a platform template (audited)' })
  @ApiZodBody(UpdateDocumentTemplateSchema)
  @ApiZodResponse(HttpStatus.OK, DocumentTemplateSchema)
  update(
    @Param('id', uuid()) id: string,
    @Body(new ZodValidationPipe(UpdateDocumentTemplateSchema)) body: UpdateDocumentTemplateRequest,
    @Req() req: AdminRequest,
  ): Promise<DocumentTemplate> {
    return this.templates.update(id, body, this.adminId(req), this.client(req));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a platform template (audited; offices keep their copies)' })
  @ApiNoContentResponse({ description: 'Deleted' })
  remove(@Param('id', uuid()) id: string, @Req() req: AdminRequest): Promise<void> {
    return this.templates.remove(id, this.adminId(req), this.client(req));
  }

  private adminId(req: AdminRequest): string {
    // AdminAuthGuard always sets it; its absence is a wiring error (500).
    if (!req.platformAdminId) throw new Error('AdminAuthGuard did not run');
    return req.platformAdminId;
  }

  private client(req: Request): ClientInfo {
    return clientFromRequest(req, this.cls.isActive() ? this.cls.getId() : null);
  }
}
