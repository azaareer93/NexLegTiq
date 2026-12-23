import { Module } from '@nestjs/common';

import { CaseQuestionsController } from './case-questions.controller';
import { CaseQuestionsService } from './case-questions.service';
import { AiModule } from '../ai/ai.module';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/**
 * Questions about a file with cited sources (D-290): asked for here. The worker module provides `CaseAnswerer`, which
 * registers the `case-question` job handler (D-130), so only the worker calls the provider.
 */
@Module({
  imports: [AiModule, DocumentsModule, LegalFilesModule],
  controllers: [CaseQuestionsController],
  providers: [CaseQuestionsService],
})
export class CaseQaModule {}
