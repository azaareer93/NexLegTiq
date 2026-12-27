import { Module } from '@nestjs/common';

import { GeneratedDocumentsController } from './generated-documents.controller';
import { GeneratedDocumentsService } from './generated-documents.service';
import { MergeValues } from './merge-values';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/** Documents generated from templates (MVP-189, D-283); the worker provides `GeneratedDocumentBuilder`. */
@Module({
  imports: [LegalFilesModule],
  controllers: [GeneratedDocumentsController],
  providers: [GeneratedDocumentsService, MergeValues],
})
export class GeneratedDocumentsModule {}
