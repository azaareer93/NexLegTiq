import { Module } from '@nestjs/common';

import { CourtProcessesController, FileProcessController } from './court-processes.controller';
import { CourtProcessesService } from './court-processes.service';
import { FileProcessService } from './file-process.service';
import { PlatformCourtProcessesController } from './platform-court-processes.controller';
import { PlatformCourtProcessesService } from './platform-court-processes.service';
import { LegalFilesModule } from '../legal-files/legal-files.module';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';
import { TimelineModule } from '../timeline/timeline.module';

/** Local court processes (MVP-192, D-273): the library, its platform admin, and the tracker on a file. */
@Module({
  imports: [LegalFilesModule, PlatformAuthModule, TimelineModule],
  controllers: [CourtProcessesController, FileProcessController, PlatformCourtProcessesController],
  providers: [CourtProcessesService, FileProcessService, PlatformCourtProcessesService],
})
export class CourtProcessesModule {}
