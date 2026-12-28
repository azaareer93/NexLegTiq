export type {
  ApiError,
  ApiErrorDetail,
  ApiErrorResponse,
  ApiMeta,
  ApiResponse,
  ApiSuccessResponse,
  PaginationMeta,
} from './api/envelope.js';
export { ERROR_CODES, isErrorCode } from './api/error-codes.js';
export type { ErrorCode } from './api/error-codes.js';
export type { Brand } from './brand.js';
export type { OfficeId, UserId } from './ids.js';
export { isLocale, SUPPORTED_LOCALES } from './locale.js';
export { ACCOUNT_TYPES, JURISDICTIONS, OFFICE_LANGUAGES } from './office.js';
export type { AccountType, Jurisdiction, OfficeLanguage } from './office.js';
export type { Locale } from './locale.js';
export {
  BILLING_METHODS,
  CLIENT_TYPES,
  FILE_STATUSES,
  FILE_TEAM_ROLES,
  FILE_TYPES,
  PARTY_TYPES,
} from './legal-file.js';
export type {
  BillingMethod,
  ClientType,
  FileStatus,
  FileTeamRole,
  FileType,
  PartyType,
} from './legal-file.js';
export { PRIORITIES } from './priority.js';
export type { Priority } from './priority.js';
export { COURT_REPORT_STATUSES, COURT_TYPES } from './court.js';
export type { CourtReportStatus, CourtType } from './court.js';
export { PLAN_MARKETS, PLATFORM_PAYMENT_METHODS, SUBSCRIPTION_STATUSES } from './subscription.js';
export {
  DIGIT_STYLES,
  EMAIL_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
} from './profile.js';
export type {
  DigitStyle,
  NotificationCategory,
  NotificationChannel,
  NotificationType,
} from './profile.js';
export type { PlanMarket, PlatformPaymentMethod, SubscriptionStatus } from './subscription.js';
export { TASK_STATUSES } from './task.js';
export {
  INVOICE_PAYMENT_METHODS,
  INVOICE_STATUSES,
  RETAINER_DEPOSIT_METHODS,
  RETAINER_ENTRY_KINDS,
} from './invoice.js';
export type { InvoicePaymentMethod, InvoiceStatus, RetainerEntryKind } from './invoice.js';
export { ONBOARDING_STATUSES, ONBOARDING_STEPS } from './onboarding.js';
export type { OnboardingStatus, OnboardingStep } from './onboarding.js';
export { PRODUCT_EVENT_TYPES } from './analytics.js';
export type { ProductEventType } from './analytics.js';
export { AUDIT_ACTIONS } from './audit.js';
export type { AuditAction } from './audit.js';
export { AI_FEEDBACK_REASONS, AI_JOB_STATUSES, AI_RISK_LEVELS, AI_SOURCE_TYPES } from './ai.js';
export type { AiFeedbackReason, AiJobStatus, AiRiskLevel, AiSourceType } from './ai.js';
export type { TaskStatus } from './task.js';
export { REMINDER_STATUSES, SESSION_OUTCOMES, SESSION_STATUSES, SESSION_TYPES } from './session.js';
export type { ReminderStatus, SessionOutcome, SessionStatus, SessionType } from './session.js';
export {
  CLIENT_UPLOAD_STATUSES,
  PORTAL_THREAD_STATUSES,
  DOCUMENT_LANGUAGES,
  DOCUMENT_STATUSES,
  DOCUMENT_TYPES,
  FOLDER_SYSTEM_KEYS,
  OCR_STATUSES,
  TEMPLATE_CATEGORIES,
  TRANSCRIPT_STATUSES,
  VOICE_NOTE_STATUSES,
  INGESTED_EMAIL_STATUSES,
  EMAIL_QUARANTINE_REASONS,
  EMAIL_ATTACHMENT_STATUSES,
} from './document.js';
export type {
  ClientUploadStatus,
  PortalThreadStatus,
  DocumentLanguage,
  DocumentStatus,
  DocumentType,
  FolderSystemKey,
  OcrStatus,
  TemplateCategory,
  TranscriptStatus,
  VoiceNoteStatus,
  IngestedEmailStatus,
  EmailQuarantineReason,
  EmailAttachmentStatus,
} from './document.js';
export {
  conditionFor,
  hasAllPermissions,
  isRole,
  hasAnyPermission,
  PERMISSION_CONDITIONS,
  PERMISSIONS,
  permissionsFor,
  ROLE_PERMISSIONS,
  ROLES,
} from './permissions.js';
export type { Permission, PermissionCondition, Role } from './permissions.js';
export { PORTAL_TIMELINE_EVENT_TYPES, TIMELINE_EVENT_TYPES } from './timeline.js';
export type { TimelineEventType } from './timeline.js';
export {
  CLAIM_KINDS,
  EVIDENCE_STRENGTHS,
  EVIDENCE_SUGGESTION_KINDS,
  EVIDENCE_SUGGESTION_STATUSES,
} from './evidence.js';
export type {
  ClaimKind,
  EvidenceStrength,
  EvidenceSuggestionKind,
  EvidenceSuggestionStatus,
} from './evidence.js';
