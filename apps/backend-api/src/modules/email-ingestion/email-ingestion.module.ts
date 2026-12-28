import { Module } from '@nestjs/common';

import { EmailImporter } from './email-import';
import { FileEmailAddressService } from './file-email-address.service';
import { InboundEmailController } from './inbound-email.controller';
import { InboundEmailReceiver } from './inbound-email.receiver';
import {
  EmailQuarantineController,
  FileCorrespondenceController,
} from './ingested-emails.controller';
import { IngestedEmailsService } from './ingested-emails.service';
import { ReplayGuard } from './replay-guard';
import { DocumentsModule } from '../documents/documents.module';
import { LegalFilesModule } from '../legal-files/legal-files.module';

/**
 * Email intake (MVP-198, D-300): the provider's webhook, file addresses, correspondence and the OM's quarantine. The
 * `batch-ingest` consumer (`EmailIngestionProcessor`, `EmailIntake`, `EmailRetention`) runs in the worker process only.
 */
@Module({
  imports: [LegalFilesModule, DocumentsModule],
  controllers: [InboundEmailController, FileCorrespondenceController, EmailQuarantineController],
  providers: [
    InboundEmailReceiver,
    ReplayGuard,
    FileEmailAddressService,
    IngestedEmailsService,
    EmailImporter,
  ],
})
export class EmailIngestionModule {}
