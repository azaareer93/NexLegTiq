import { Module } from '@nestjs/common';

import { EmailProcessor } from './email.processor';
import { AuditRetentionProcessor } from '../common/audit/audit-retention.processor';
import { CoreModule } from '../common/core/core.module';
import { MailModule } from '../common/mail/mail.module';
import { QueueModule } from '../common/queue/queue.module';
import { RealtimeModule } from '../common/realtime/realtime.module';
import { StorageModule } from '../common/storage/storage.module';
import { DatabaseModule } from '../database/database.module';
import { AiModule } from '../modules/ai/ai.module';
import { AiProcessor } from '../modules/ai/workers/ai.processor';
import { LegalResearcher } from '../modules/ai-research/legal-researcher';
import { DocumentSummarizer } from '../modules/ai-summaries/document-summarizer';
import { SessionSummarizer } from '../modules/ai-summaries/session-summarizer';
import { VoiceNoteTaskSuggester } from '../modules/ai-summaries/voice-note-task-suggester';
import { InvitationLinks } from '../modules/auth/invitation-links';
import { PasswordResetLinks } from '../modules/auth/password-reset-links';
import { VerificationLinks } from '../modules/auth/verification-links';
import { CaseAnswerer } from '../modules/case-qa/case-answerer';
import { ContractAnalyzer } from '../modules/contract-analysis/contract-analyzer';
import { OfficeExportBuilder } from '../modules/data-export/office-export.builder';
import { ClientUploadScan } from '../modules/documents/client-upload-scan';
import { DocumentExtraction } from '../modules/documents/document-extraction';
import { DocumentScan } from '../modules/documents/document-scan';
import { ClamavScanner } from '../modules/documents/upload/clamav-scanner';
import { UploadIntake } from '../modules/documents/upload/upload-intake';
import { OcrProcessor } from '../modules/documents/workers/ocr.processor';
import { EmailImporter } from '../modules/email-ingestion/email-import';
import { EmailIntake } from '../modules/email-ingestion/email-intake';
import { EmailRetention } from '../modules/email-ingestion/email-retention';
import { EmailIngestionProcessor } from '../modules/email-ingestion/workers/email-ingestion.processor';
import { EmbeddingIndexer } from '../modules/embeddings/embedding-indexer';
import { EmbeddingQueue } from '../modules/embeddings/embedding-queue';
import { EvidencePassages } from '../modules/evidence/evidence-passages';
import { EvidenceSuggester } from '../modules/evidence/evidence-suggester';
import { GeneratedDocumentBuilder } from '../modules/generated-documents/generated-document.builder';
import { MergeValues } from '../modules/generated-documents/merge-values';
import { InvoiceOverdueSweep } from '../modules/invoices/invoice-overdue.sweep';
import { InvoicePdfRenderer } from '../modules/invoices/pdf/invoice-pdf.renderer';
import { LegalFilesModule } from '../modules/legal-files/legal-files.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { NotificationProcessor } from '../modules/notifications/workers/notification.processor';
import { OfficePurge } from '../modules/office-deletion/office-purge';
import { ReceiptPdfRenderer } from '../modules/platform-payments/receipt-pdf.renderer';
import {
  PortalInvitationLinks,
  PortalPasswordResetLinks,
} from '../modules/portal-auth/portal-links';
import { ReminderDelivery } from '../modules/sessions/reminder-delivery';
import { ReminderScheduler } from '../modules/sessions/reminder-scheduler';
import { ReminderProcessor } from '../modules/sessions/workers/reminder.processor';
import { SubscriptionsModule } from '../modules/subscriptions/subscriptions.module';
import { TaskReminders } from '../modules/tasks/task-reminders';
import { TimelineModule } from '../modules/timeline/timeline.module';
import { TranscriptionAccess } from '../modules/voice-notes/transcription/transcription-access';
import { VoiceNoteTranscriber } from '../modules/voice-notes/transcription/voice-note-transcriber';
import { VoiceNoteScan } from '../modules/voice-notes/voice-note-scan';

/**
 * Root module of the worker process (D-011). Processors (`TenantProcessor` subclasses) are registered only here, so
 * only this process consumes jobs; feature modules export them for this module to provide.
 */
@Module({
  imports: [
    CoreModule,
    DatabaseModule,
    QueueModule,
    RealtimeModule,
    StorageModule,
    MailModule,
    SubscriptionsModule,
    NotificationsModule,
    TimelineModule,
    AiModule,
    // CaseAccessService, for UploadIntake's checks of a generated document's file.
    LegalFilesModule,
  ],
  providers: [
    EmailProcessor,
    AuditRetentionProcessor,
    InvoiceOverdueSweep,
    InvoicePdfRenderer,
    ReceiptPdfRenderer,
    VerificationLinks,
    PasswordResetLinks,
    InvitationLinks,
    PortalInvitationLinks,
    PortalPasswordResetLinks,
    NotificationProcessor,
    ReminderProcessor,
    ReminderDelivery,
    ReminderScheduler,
    TaskReminders,
    AiProcessor,
    DocumentSummarizer,
    ContractAnalyzer,
    CaseAnswerer,
    EmbeddingIndexer,
    EmbeddingQueue,
    EvidencePassages,
    EvidenceSuggester,
    LegalResearcher,
    OfficeExportBuilder,
    OfficePurge,
    SessionSummarizer,
    OcrProcessor,
    DocumentScan,
    ClientUploadScan,
    VoiceNoteScan,
    EmailIngestionProcessor,
    EmailIntake,
    EmailImporter,
    EmailRetention,
    TranscriptionAccess,
    VoiceNoteTranscriber,
    VoiceNoteTaskSuggester,
    DocumentExtraction,
    ClamavScanner,
    GeneratedDocumentBuilder,
    MergeValues,
    UploadIntake,
  ],
})
export class WorkerModule {}
