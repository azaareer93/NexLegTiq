import { Module } from '@nestjs/common';

import { ContractAnalysisController } from './contract-analysis.controller';
import { ContractAnalysisService } from './contract-analysis.service';
import { AiModule } from '../ai/ai.module';
import { DocumentsModule } from '../documents/documents.module';

/**
 * Contract analysis (D-274): asked for here. The worker module provides `ContractAnalyzer`, which registers the
 * `analyze-contract` job handler (D-130), so only the worker runs it.
 */
@Module({
  imports: [AiModule, DocumentsModule],
  controllers: [ContractAnalysisController],
  providers: [ContractAnalysisService],
})
export class ContractAnalysisModule {}
