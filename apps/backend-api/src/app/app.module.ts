import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { ProductEventInterceptor } from '../common/analytics/product-event.interceptor';
import { RedisThrottlerStorage } from '../common/cache/redis-throttler.storage';
import { CoreModule } from '../common/core/core.module';
import { GlobalExceptionFilter } from '../common/errors/global-exception.filter';
import { EnvelopeInterceptor } from '../common/http/envelope.interceptor';
import { MailModule } from '../common/mail/mail.module';
import { QueueModule } from '../common/queue/queue.module';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { RealtimeGatewayModule, RealtimeModule } from '../common/realtime/realtime.module';
import { StorageModule } from '../common/storage/storage.module';
import { TenantInterceptor } from '../common/tenancy/tenant.interceptor';
import { DatabaseModule } from '../database/database.module';
import { HealthModule } from '../health/health.module';
import { MetricsModule } from '../metrics/metrics.module';
import { AiModule } from '../modules/ai/ai.module';
import { AiResearchModule } from '../modules/ai-research/ai-research.module';
import { AiSummariesModule } from '../modules/ai-summaries/ai-summaries.module';
import { AuditLogModule } from '../modules/audit-log/audit-log.module';
import { AuthModule } from '../modules/auth/auth.module';
import { JwtAuthGuard } from '../modules/auth/jwt-auth.guard';
import { CalendarFeedModule } from '../modules/calendar-feed/calendar-feed.module';
import { CaseQaModule } from '../modules/case-qa/case-qa.module';
import { ClientsModule } from '../modules/clients/clients.module';
import { ContractAnalysisModule } from '../modules/contract-analysis/contract-analysis.module';
import { CourtProcessesModule } from '../modules/court-processes/court-processes.module';
import { CourtsModule } from '../modules/courts/courts.module';
import { DashboardModule } from '../modules/dashboard/dashboard.module';
import { DataExportModule } from '../modules/data-export/data-export.module';
import { DocumentTemplatesModule } from '../modules/document-templates/document-templates.module';
import { DocumentsModule } from '../modules/documents/documents.module';
import { EmailIngestionModule } from '../modules/email-ingestion/email-ingestion.module';
import { EvidenceModule } from '../modules/evidence/evidence.module';
import { FileParticipantsModule } from '../modules/file-participants/file-participants.module';
import { GeneratedDocumentsModule } from '../modules/generated-documents/generated-documents.module';
import { InvoicesModule } from '../modules/invoices/invoices.module';
import { LegalFileTypesModule } from '../modules/legal-file-types/legal-file-types.module';
import { LegalFilesModule } from '../modules/legal-files/legal-files.module';
import { NotesModule } from '../modules/notes/notes.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { OfficeDeletionModule } from '../modules/office-deletion/office-deletion.module';
import { OfficesModule } from '../modules/offices/offices.module';
import { PartiesModule } from '../modules/parties/parties.module';
import { PlatformAuthModule } from '../modules/platform-auth/platform-auth.module';
import { PlatformOfficesModule } from '../modules/platform-offices/platform-offices.module';
import { PlatformPaymentsModule } from '../modules/platform-payments/platform-payments.module';
import { PlatformPlansModule } from '../modules/platform-plans/platform-plans.module';
import { PlatformUsageModule } from '../modules/platform-usage/platform-usage.module';
import { PortalModule } from '../modules/portal/portal.module';
import { PortalAuthModule } from '../modules/portal-auth/portal-auth.module';
import { PortalMessagesModule } from '../modules/portal-messages/portal-messages.module';
import { SearchModule } from '../modules/search/search.module';
import { SessionsModule } from '../modules/sessions/sessions.module';
import { SimilarCasesModule } from '../modules/similar-cases/similar-cases.module';
import { SubscriptionGuard } from '../modules/subscriptions/subscription.guard';
import { SubscriptionsModule } from '../modules/subscriptions/subscriptions.module';
import { TasksModule } from '../modules/tasks/tasks.module';
import { TimeEntriesModule } from '../modules/time-entries/time-entries.module';
import { TimelineModule } from '../modules/timeline/timeline.module';
import { UsersModule } from '../modules/users/users.module';
import { VoiceNotesModule } from '../modules/voice-notes/voice-notes.module';
import { WitnessesModule } from '../modules/witnesses/witnesses.module';

/** Root module of the HTTP API. */
@Module({
  imports: [
    CoreModule,
    DatabaseModule,
    // Producers only: the HTTP app enqueues, the worker process consumes (D-011).
    QueueModule,
    RealtimeModule,
    RealtimeGatewayModule,
    StorageModule,
    MailModule,
    HealthModule,
    MetricsModule,
    AuthModule,
    PlatformAuthModule,
    PlatformOfficesModule,
    PlatformUsageModule,
    PlatformPlansModule,
    PlatformPaymentsModule,
    PortalAuthModule,
    PortalModule,
    PortalMessagesModule,
    SubscriptionsModule,
    NotificationsModule,
    TimelineModule,
    DashboardModule,
    SearchModule,
    TimeEntriesModule,
    InvoicesModule,
    NotesModule,
    VoiceNotesModule,
    EmailIngestionModule,
    WitnessesModule,
    AiModule,
    AiSummariesModule,
    AiResearchModule,
    ContractAnalysisModule,
    CaseQaModule,
    EvidenceModule,
    SimilarCasesModule,
    CalendarFeedModule,
    ClientsModule,
    CourtsModule,
    LegalFileTypesModule,
    CourtProcessesModule,
    LegalFilesModule,
    OfficesModule,
    OfficeDeletionModule,
    SessionsModule,
    DocumentsModule,
    DocumentTemplatesModule,
    GeneratedDocumentsModule,
    TasksModule,
    DataExportModule,
    AuditLogModule,
    PartiesModule,
    FileParticipantsModule,
    UsersModule,
    // Default 100 requests/min per IP (api-conventions.md); auth routes set stricter limits with @Throttle. Counters live
    // in Redis so both API containers share them (D-269).
    ThrottlerModule.forRootAsync({
      inject: [RedisThrottlerStorage],
      useFactory: (storage: RedisThrottlerStorage) => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 100 }],
        storage,
      }),
    }),
  ],
  providers: [
    // Guards run in registration order: rate limit (also for unauthenticated callers), authentication
    // (deny-by-default, @Public() opts out), permissions, then plan features and read-only mode (D-122).
    // useExisting (like JwtAuthGuard) so tests can replace the guard with overrideProvider.
    ThrottlerGuard,
    { provide: APP_GUARD, useExisting: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useExisting: SubscriptionGuard },
    // First: fills CLS (officeId, userId, …) from req.user before anything reads it.
    { provide: APP_INTERCEPTOR, useClass: TenantInterceptor },
    // Records a route's @TrackProductEvent once it succeeded (D-215).
    { provide: APP_INTERCEPTOR, useClass: ProductEventInterceptor },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
export class AppModule {}
