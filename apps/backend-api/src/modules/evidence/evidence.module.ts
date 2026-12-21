import { Module } from '@nestjs/common';

import { EvidenceSuggestionsService } from './evidence-suggestions.service';
import { EvidenceSuggestionsController, FileClaimsController } from './evidence.controller';
import { FileClaimsService } from './file-claims.service';
import { AiModule } from '../ai/ai.module';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/**
 * Claims and AI evidence suggestions (D-281): asked for here. The worker module provides `EvidenceSuggester` (with
 * `EvidencePassages`), which registers the `evidence-suggestions` job handler (D-130), so only the worker runs it.
 */
@Module({
  imports: [AiModule, DocumentsModule, LegalFilesModule],
  controllers: [FileClaimsController, EvidenceSuggestionsController],
  providers: [FileClaimsService, EvidenceSuggestionsService],
})
export class EvidenceModule {}
