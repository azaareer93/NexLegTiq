import { Module } from '@nestjs/common';

import { OfficePortalMessagesController } from './office-portal-messages.controller';
import { OfficePortalMessagesService } from './office-portal-messages.service';
import { PortalMessageNotifier } from './portal-message-notifier';
import { PortalMessagesController } from './portal-messages.controller';
import { PortalMessagesService } from './portal-messages.service';
import { LegalFilesModule } from '../legal-files/legal-files.module';
import { PortalAuthModule } from '../portal-auth/portal-auth.module';
import { TimelineModule } from '../timeline/timeline.module';

/** Portal messaging (MVP-202, D-280): the client's side on the portal realm, the office's side on the file. */
@Module({
  imports: [PortalAuthModule, LegalFilesModule, TimelineModule],
  controllers: [PortalMessagesController, OfficePortalMessagesController],
  providers: [PortalMessagesService, OfficePortalMessagesService, PortalMessageNotifier],
})
export class PortalMessagesModule {}
