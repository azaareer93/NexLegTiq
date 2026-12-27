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
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AiJobAcceptedSchema,
  DownloadLinkSchema,
  TranscribeVoiceNoteRequestSchema,
  UpdateVoiceNoteTranscriptRequestSchema,
  VoiceNoteSchema,
  VoiceNoteTranscriptSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiJobAccepted,
  DownloadLink,
  TranscribeVoiceNoteRequest,
  UpdateVoiceNoteTranscriptRequest,
  VoiceNote,
  VoiceNoteTranscript,
} from '@nexlegtiq/shared-contracts';
import type { Request } from 'express';

import { VoiceNoteTranscriptsService } from './transcription/voice-note-transcripts.service';
import { VoiceNotesService } from './voice-notes.service';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { ZodValidationPipe } from '../../common/http/zod-validation.pipe';
import { ApiZodBody, ApiZodResponse } from '../../common/openapi/api-zod.decorators';
import { RequireAnyPermission } from '../../common/rbac/permissions.decorator';

const uuid = new ParseUUIDPipe({ exceptionFactory: () => new ResourceNotFoundException() });
const READ = ['view:all:cases', 'view:assigned:cases'] as const;
const EDIT = ['edit:any:case', 'edit:assigned:case'] as const;

/** A file's voice notes (MVP-195, D-291), with the rights of its written notes (D-154). Never on the client portal. */
@ApiTags('cases')
@ApiBearerAuth('JWT')
@Controller('cases/:id/voice-notes')
export class VoiceNotesController {
  constructor(
    private readonly notes: VoiceNotesService,
    private readonly transcripts: VoiceNoteTranscriptsService,
  ) {}

  @Get()
  @RequireAnyPermission(...READ)
  @ApiOperation({
    summary: "A file's voice notes, newest first (confidential ones for OM and the file's people)",
  })
  @ApiZodResponse(HttpStatus.OK, VoiceNoteSchema.array())
  list(@Param('id', uuid) fileId: string): Promise<VoiceNote[]> {
    return this.notes.list(fileId);
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireAnyPermission(...EDIT)
  // As document uploads (api-conventions.md).
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Add a voice note: isConfidential?, durationSeconds?, then file (webm/ogg/m4a/mp3/wav, 50 MB); scanned in the background',
  })
  @ApiZodResponse(HttpStatus.ACCEPTED, VoiceNoteSchema)
  create(@Param('id', uuid) fileId: string, @Req() req: Request): Promise<VoiceNote> {
    return this.notes.create(fileId, req);
  }

  @Get(':noteId/download')
  @RequireAnyPermission(...READ)
  @ApiOperation({
    summary:
      'A 15-minute link to play it (audited); 422 STO-004 when quarantined, BIZ-015 while not scanned clean',
  })
  @ApiZodResponse(HttpStatus.OK, DownloadLinkSchema)
  download(
    @Param('id', uuid) fileId: string,
    @Param('noteId', uuid) noteId: string,
  ): Promise<DownloadLink> {
    return this.notes.download(fileId, noteId);
  }

  @Post(':noteId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireAnyPermission(...EDIT)
  @ApiOperation({
    summary:
      'Scan a voice note again whose scan failed or was lost (canRetry); 422 BIZ-016 otherwise',
  })
  @ApiZodResponse(HttpStatus.ACCEPTED, VoiceNoteSchema)
  retry(
    @Param('id', uuid) fileId: string,
    @Param('noteId', uuid) noteId: string,
  ): Promise<VoiceNote> {
    return this.notes.retry(fileId, noteId);
  }

  @Post(':noteId/transcript')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireAnyPermission(...EDIT)
  // Each request may send audio to the paid speech provider.
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Transcribe a voice note (D-298): 202 with the job (the same job while one runs); not READY → 422 BIZ-015, quarantined → 422 STO-004, confidential → 422 BIZ-036, has a transcript → 422 BIZ-035, off for the office → 403 AI-005, plan → 403 AUTH-102/103',
  })
  @ApiZodBody(TranscribeVoiceNoteRequestSchema)
  @ApiZodResponse(HttpStatus.ACCEPTED, AiJobAcceptedSchema)
  transcribe(
    @Param('id', uuid) fileId: string,
    @Param('noteId', uuid) noteId: string,
    @Body(new ZodValidationPipe(TranscribeVoiceNoteRequestSchema)) body: TranscribeVoiceNoteRequest,
  ): Promise<AiJobAccepted> {
    return this.transcripts.request(fileId, noteId, body);
  }

  @Get(':noteId/transcript')
  @RequireAnyPermission(...READ)
  @ApiOperation({ summary: "A voice note's transcript and its status (D-298)" })
  @ApiZodResponse(HttpStatus.OK, VoiceNoteTranscriptSchema)
  transcript(
    @Param('id', uuid) fileId: string,
    @Param('noteId', uuid) noteId: string,
  ): Promise<VoiceNoteTranscript> {
    return this.transcripts.get(fileId, noteId);
  }

  @Patch(':noteId/transcript')
  @RequireAnyPermission(...EDIT)
  @ApiOperation({
    summary:
      'Correct a transcript (its author, or OM/SL; audited); no transcript yet → 422 BIZ-035',
  })
  @ApiZodBody(UpdateVoiceNoteTranscriptRequestSchema)
  @ApiZodResponse(HttpStatus.OK, VoiceNoteTranscriptSchema)
  editTranscript(
    @Param('id', uuid) fileId: string,
    @Param('noteId', uuid) noteId: string,
    @Body(new ZodValidationPipe(UpdateVoiceNoteTranscriptRequestSchema))
    body: UpdateVoiceNoteTranscriptRequest,
  ): Promise<VoiceNoteTranscript> {
    return this.transcripts.update(fileId, noteId, body);
  }

  @Delete(':noteId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Delete a voice note and its audio (its author, or OM/SL)' })
  @ApiNoContentResponse()
  remove(@Param('id', uuid) fileId: string, @Param('noteId', uuid) noteId: string): Promise<void> {
    return this.notes.remove(fileId, noteId);
  }
}
