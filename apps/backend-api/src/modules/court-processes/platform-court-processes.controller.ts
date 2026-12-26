import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AdminCourtProcessQuerySchema,
  CourtProcessSchema,
  CreateCourtProcessSchema,
  UpdateCourtProcessSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AdminCourtProcessQuery,
  CourtProcess,
  CreateCourtProcessRequest,
  UpdateCourtProcessRequest,
} from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';

import { PlatformCourtProcessesService } from './platform-court-processes.service';
import { Public } from '../../common/auth/public.decorator';
import { clientFromRequest } from '../../common/context/client-info';
import type { ClientInfo } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodQuery, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { AdminAuthGuard, AdminRealmGuard } from '../platform-auth/admin-guards';

const uuid = () => new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });
const MINUTE_MS = 60_000;
type AdminRequest = Request & { platformAdminId?: string };

/** Platform realm (D-145): court processes per country (MVP-192, D-273). No delete — deactivate. Audited. */
@ApiTags('admin')
@ApiBearerAuth('JWT')
@Public()
@UseGuards(AdminRealmGuard, AdminAuthGuard)
@Throttle({ default: { limit: 60, ttl: MINUTE_MS } })
@Controller('admin/court-processes')
export class PlatformCourtProcessesController {
  constructor(
    private readonly processes: PlatformCourtProcessesService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  @Get()
  @ApiOperation({ summary: "A country's platform court processes" })
  @ApiZodQuery(AdminCourtProcessQuerySchema)
  @ApiZodResponse(HttpStatus.OK, z.array(CourtProcessSchema))
  list(
    @Query(new ZodValidationPipe(AdminCourtProcessQuerySchema)) query: AdminCourtProcessQuery,
  ): Promise<CourtProcess[]> {
    return this.processes.list(query);
  }

  @Post()
  @ApiOperation({ summary: 'Add a platform court process to a country (audited)' })
  @ApiZodBody(CreateCourtProcessSchema)
  @ApiZodResponse(HttpStatus.CREATED, CourtProcessSchema)
  create(
    @Body(new ZodValidationPipe(CreateCourtProcessSchema)) body: CreateCourtProcessRequest,
    @Req() req: AdminRequest,
  ): Promise<CourtProcess> {
    return this.processes.create(body, this.adminId(req), this.client(req));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit, deactivate or reactivate a platform court process (audited)' })
  @ApiZodBody(UpdateCourtProcessSchema)
  @ApiZodResponse(HttpStatus.OK, CourtProcessSchema)
  update(
    @Param('id', uuid()) id: string,
    @Body(new ZodValidationPipe(UpdateCourtProcessSchema)) body: UpdateCourtProcessRequest,
    @Req() req: AdminRequest,
  ): Promise<CourtProcess> {
    return this.processes.update(id, body, this.adminId(req), this.client(req));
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
