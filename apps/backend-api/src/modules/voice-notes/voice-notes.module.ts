import { Module } from '@nestjs/common';

import { TranscriptionAccess } from './transcription/transcription-access';
import { VoiceNoteTranscriptsService } from './transcription/voice-note-transcripts.service';
import { VoiceNotesController } from './voice-notes.controller';
import { VoiceNotesService } from './voice-notes.service';
import { AiModule } from '../ai/ai.module';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/**
 * Voice notes of files (MVP-195, D-291) and their transcripts (MVP-196, D-298). Their scan (`VoiceNoteScan`) and the
 * transcription job (`VoiceNoteTranscriber`) are provided by the worker process only.
 */
@Module({
  imports: [LegalFilesModule, DocumentsModule, AiModule],
  controllers: [VoiceNotesController],
  providers: [VoiceNotesService, VoiceNoteTranscriptsService, TranscriptionAccess],
  exports: [TranscriptionAccess],
})
export class VoiceNotesModule {}
