import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  FileEmailAddressSchema,
  IngestedEmailDetailSchema,
  IngestedEmailSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  FileEmailAddress,
  IngestedEmail,
  IngestedEmailDetail,
} from '@nexlegtiq/shared-contracts';

import { FileEmailAddressService } from './file-email-address.service';
import { IngestedEmailsService } from './ingested-emails.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequireAnyPermission, RequirePermissions } from '../../common/rbac/permissions.decorator';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });
const READ = ['view:all:cases', 'view:assigned:cases'] as const;

/** A file's inbound address and correspondence (MVP-198, D-300): for everyone who reads the file. */
@ApiTags('cases')
@ApiBearerAuth('JWT')
@RequireAnyPermission(...READ)
@Controller('cases/:id')
export class FileCorrespondenceController {
  constructor(
    private readonly addresses: FileEmailAddressService,
    private readonly emails: IngestedEmailsService,
  ) {}

  @Get('email-address')
  @ApiOperation({
    summary:
      "The file's inbound address (made on first look); `enabled: false` while email intake is off",
  })
  @ApiZodResponse(HttpStatus.OK, FileEmailAddressSchema)
  address(@Param('id', uuid) fileId: string): Promise<FileEmailAddress> {
    return this.addresses.get(fileId);
  }

  @Post('email-address/rotate')
  @RequirePermissions('manage:office')
  @ApiOperation({
    summary:
      'Replace the address (OM): the old one stops at once (audited, never the address itself)',
  })
  @ApiZodResponse(HttpStatus.CREATED, FileEmailAddressSchema)
  rotate(@Param('id', uuid) fileId: string): Promise<FileEmailAddress> {
    return this.addresses.rotate(fileId);
  }

  @Get('emails')
  @ApiOperation({
    summary:
      "The file's correspondence: accepted emails, newest 200, attachments as document links",
  })
  @ApiZodResponse(HttpStatus.OK, IngestedEmailSchema.array())
  list(@Param('id', uuid) fileId: string): Promise<IngestedEmail[]> {
    return this.emails.listForFile(fileId);
  }

  @Get('emails/:emailId')
  @ApiOperation({ summary: 'One email with its plain-text body (null after 90 days)' })
  @ApiZodResponse(HttpStatus.OK, IngestedEmailDetailSchema)
  get(
    @Param('id', uuid) fileId: string,
    @Param('emailId', uuid) emailId: string,
  ): Promise<IngestedEmailDetail> {
    return this.emails.getForFile(fileId, emailId);
  }
}

/** The office's quarantine of emails from senders who are not its users (D-300): the OM's to accept or drop. */
@ApiTags('cases')
@ApiBearerAuth('JWT')
@RequirePermissions('manage:office')
@Controller('ingested-emails/quarantine')
export class EmailQuarantineController {
  constructor(private readonly emails: IngestedEmailsService) {}

  @Get()
  @ApiOperation({ summary: 'Held emails across files, newest 200, with the reason each was held' })
  @ApiZodResponse(HttpStatus.OK, IngestedEmailSchema.array())
  list(): Promise<IngestedEmail[]> {
    return this.emails.listQuarantine();
  }

  @Get(':emailId')
  @ApiOperation({ summary: 'One held email with its plain-text body, to decide' })
  @ApiZodResponse(HttpStatus.OK, IngestedEmailDetailSchema)
  get(@Param('emailId', uuid) emailId: string): Promise<IngestedEmailDetail> {
    return this.emails.getQuarantined(emailId);
  }

  @Post(':emailId/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Take it into its file: attachments become documents (scanned); reviewed → 422 BIZ-037, archived file → 422 BIZ-007',
  })
  @ApiZodResponse(HttpStatus.OK, IngestedEmailDetailSchema)
  accept(@Param('emailId', uuid) emailId: string): Promise<IngestedEmailDetail> {
    return this.emails.accept(emailId);
  }

  @Post(':emailId/drop')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary:
      'Drop it: body and attachments deleted, the sender and subject kept; reviewed → 422 BIZ-037',
  })
  @ApiNoContentResponse()
  drop(@Param('emailId', uuid) emailId: string): Promise<void> {
    return this.emails.drop(emailId);
  }
}
