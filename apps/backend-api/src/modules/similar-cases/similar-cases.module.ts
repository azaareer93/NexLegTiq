import { Module } from '@nestjs/common';

import { SimilarCasesController } from './similar-cases.controller';
import { SimilarCasesRepository } from './similar-cases.repository';
import { SimilarCasesService } from './similar-cases.service';
import { AiModule } from '../ai/ai.module';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/** Similar cases (D-289): reads the profile vectors the `embed` job keeps (D-271). */
@Module({
  imports: [AiModule, LegalFilesModule],
  controllers: [SimilarCasesController],
  providers: [SimilarCasesService, SimilarCasesRepository],
})
export class SimilarCasesModule {}
