import { Module } from '@nestjs/common';

import { VoiceNotesController } from './voice-notes.controller';
import { VoiceNotesService } from './voice-notes.service';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/** Voice notes of files (MVP-195, D-291). Their scan (`VoiceNoteScan`) is provided by the worker process only. */
@Module({
  imports: [LegalFilesModule, DocumentsModule],
  controllers: [VoiceNotesController],
  providers: [VoiceNotesService],
})
export class VoiceNotesModule {}
