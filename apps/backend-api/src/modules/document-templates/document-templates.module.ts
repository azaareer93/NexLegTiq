import { Module } from '@nestjs/common';

import { DocumentTemplatesController } from './document-templates.controller';
import { DocumentTemplatesService } from './document-templates.service';
import { PlatformTemplatesController } from './platform-templates.controller';
import { PlatformTemplatesService } from './platform-templates.service';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';

/** Document templates (MVP-188, D-272): platform templates the admin manages, offices' own templates. */
@Module({
  imports: [PlatformAuthModule],
  controllers: [DocumentTemplatesController, PlatformTemplatesController],
  providers: [DocumentTemplatesService, PlatformTemplatesService],
})
export class DocumentTemplatesModule {}
