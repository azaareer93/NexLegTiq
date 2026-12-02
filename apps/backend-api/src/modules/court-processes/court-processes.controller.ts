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
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CompleteProcessStepSchema,
  CourtProcessQuerySchema,
  CourtProcessSchema,
  FileProcessSchema,
  FileProcessTrackerSchema,
  StartFileProcessSchema,
  UpdateCourtProcessSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  CompleteProcessStepRequest,
  CourtProcess,
  CourtProcessQuery,
  FileProcess,
  FileProcessTracker,
  StartFileProcessRequest,
  UpdateCourtProcessRequest,
} from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

import { CourtProcessesService } from './court-processes.service';
import { FileProcessService } from './file-process.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodQuery, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequireAnyPermission, RequirePermissions } from '../../common/rbac/permissions.decorator';
import { READ_REFERENCE } from '../courts/reference-permissions';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });
const EDIT = ['edit:any:case', 'edit:assigned:case'] as const;

/**
 * The office's court process library (MVP-192, D-273): read by everyone who sees files (like courts, D-115); copied,
 * edited and deleted by `manage:office` (like task templates). Platform rows are read-only (403 AUTH-100).
 */
@ApiTags('court-processes')
@ApiBearerAuth('JWT')
@Controller('court-processes')
export class CourtProcessesController {
  constructor(private readonly processes: CourtProcessesService) {}

  @Get()
  @RequireAnyPermission(...READ_REFERENCE)
  @ApiOperation({ summary: "Active platform processes of the office's country and its own copies" })
  @ApiZodQuery(CourtProcessQuerySchema)
  @ApiZodResponse(HttpStatus.OK, z.array(CourtProcessSchema))
  list(
    @Query(new ZodValidationPipe(CourtProcessQuerySchema)) query: CourtProcessQuery,
  ): Promise<CourtProcess[]> {
    return this.processes.list(query);
  }

  @Get(':id')
  @RequireAnyPermission(...READ_REFERENCE)
  @ApiZodResponse(HttpStatus.OK, CourtProcessSchema)
  get(@Param('id', uuid) id: string): Promise<CourtProcess> {
    return this.processes.get(id);
  }

  @Post(':id/copy')
  @RequirePermissions('manage:office')
  @ApiOperation({
    summary: "Copy a process of the office's country into the office's own (audited)",
  })
  @ApiZodResponse(HttpStatus.CREATED, CourtProcessSchema)
  copy(@Param('id', uuid) id: string): Promise<CourtProcess> {
    return this.processes.copy(id);
  }

  @Patch(':id')
  @RequirePermissions('manage:office')
  @ApiOperation({ summary: "Edit the office's own copy (platform rows: 403 AUTH-100; audited)" })
  @ApiZodBody(UpdateCourtProcessSchema)
  @ApiZodResponse(HttpStatus.OK, CourtProcessSchema)
  update(
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(UpdateCourtProcessSchema)) body: UpdateCourtProcessRequest,
  ): Promise<CourtProcess> {
    return this.processes.update(id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions('manage:office')
  @ApiOperation({ summary: "Delete the office's own copy; files tracking it keep their snapshot" })
  @ApiNoContentResponse()
  remove(@Param('id', uuid) id: string): Promise<void> {
    return this.processes.remove(id);
  }
}

/** The court process tracked on a file (MVP-192, D-273): read with the file, changed by whoever may edit it. */
@ApiTags('cases')
@ApiBearerAuth('JWT')
@Controller('cases/:id/process')
export class FileProcessController {
  constructor(private readonly process: FileProcessService) {}

  @Get()
  @RequireAnyPermission('view:all:cases', 'view:assigned:cases')
  @ApiOperation({ summary: "The file's court process tracker and the processes that fit the file" })
  @ApiZodResponse(HttpStatus.OK, FileProcessSchema)
  get(@Param('id', uuid) fileId: string): Promise<FileProcess> {
    return this.process.get(fileId);
  }

  @Put()
  @RequireAnyPermission(...EDIT)
  @ApiOperation({
    summary:
      'Start a process on the file, or replace it while no step is completed (else 422 BIZ-031)',
  })
  @ApiZodBody(StartFileProcessSchema)
  @ApiZodResponse(HttpStatus.OK, FileProcessTrackerSchema)
  start(
    @Param('id', uuid) fileId: string,
    @Body(new ZodValidationPipe(StartFileProcessSchema)) body: StartFileProcessRequest,
  ): Promise<FileProcessTracker> {
    return this.process.start(fileId, body.processId);
  }

  @Post('steps/:stepId/complete')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(...EDIT)
  @ApiOperation({
    summary: 'Complete the current step (else 422 BIZ-030); timeline event and audit',
  })
  @ApiZodBody(CompleteProcessStepSchema)
  @ApiZodResponse(HttpStatus.OK, FileProcessTrackerSchema)
  complete(
    @Param('id', uuid) fileId: string,
    @Param('stepId', uuid) stepId: string,
    @Body(new ZodValidationPipe(CompleteProcessStepSchema)) body: CompleteProcessStepRequest,
  ): Promise<FileProcessTracker> {
    return this.process.complete(fileId, stepId, body);
  }

  @Delete('steps/:stepId/complete')
  @RequireAnyPermission(...EDIT)
  @ApiOperation({
    summary: 'Undo the last completed step (else 422 BIZ-030); timeline event and audit',
  })
  @ApiZodResponse(HttpStatus.OK, FileProcessTrackerSchema)
  undo(
    @Param('id', uuid) fileId: string,
    @Param('stepId', uuid) stepId: string,
  ): Promise<FileProcessTracker> {
    return this.process.undo(fileId, stepId);
  }
}
