export { ApiError, REQUEST_ID_HEADER, toApiError } from './api-error.js';
export {
  createApiClient,
  IDEMPOTENCY_HEADER,
  idempotencyHeaders,
  REQUEST_TIMEOUT_MS,
} from './api-client.js';
export type { ApiClient, ApiClientConfig, ApiRequest, Page, Realm } from './api-client.js';
export { API_BASE_PATH, buildApiUrl } from './api-url.js';
export {
  authApi,
  clientsApi,
  courtsApi,
  dashboardApi,
  officesApi,
  sessionsApi,
  usersApi,
} from './resources.js';
export type {
  ClientListParams,
  ClientSession,
  CourtListParams,
  FileSessionsParams,
  SessionCalendarParams,
} from './resources.js';
export { clientUploadsApi } from './client-uploads.js';
export { voiceNotesApi } from './voice-notes.js';
export { correspondenceApi, emailQuarantineApi } from './ingested-emails.js';
export type { VoiceNoteInput } from './voice-notes.js';
export { documentsApi, foldersApi } from './documents.js';
export type { DocumentListParams, UploadInput, VersionInput } from './documents.js';
export { taskTemplatesApi, tasksApi } from './tasks.js';
export type { TaskListParams } from './tasks.js';
export { partiesApi } from './parties.js';
export type { ConflictListParams } from './parties.js';
export { casesApi } from './cases.js';
export { adminFileTypesApi, fileTypesApi } from './file-types.js';
export type { CaseListParams } from './cases.js';
export { aiApi } from './ai.js';
export { exportsApi } from './exports.js';
export { auditApi } from './audit.js';
export { notificationsApi } from './notifications.js';
export { searchApi } from './search.js';
export type { SearchParams } from './search.js';
export type { NotificationListParams } from './notifications.js';
export { calendarFeedApi } from './calendar-feed.js';
export { profileApi } from './profile.js';
export { adminOfficesApi } from './admin-offices.js';
export type { AdminOfficeListParams } from './admin-offices.js';
export { adminPaymentsApi } from './admin-payments.js';
export { adminCourtsApi } from './admin-courts.js';
export type {
  AdminCourtListParams,
  AdminCourtReportListParams,
  AdminOfficeCourtListParams,
} from './admin-courts.js';
export { adminCourtProcessesApi, courtProcessesApi, fileProcessApi } from './court-processes.js';
export type { AdminCourtProcessListParams, CourtProcessListParams } from './court-processes.js';
export { adminTemplatesApi, generatedDocumentsApi, templatesApi } from './templates.js';
export type { AdminTemplateListParams, TemplateListParams } from './templates.js';
export { adminPlansApi } from './admin-plans.js';
export { adminUsageApi } from './admin-usage.js';
export { invoicesApi } from './invoices.js';
export { adminAuthApi } from './admin-auth.js';
export type { AdminClientSession } from './admin-auth.js';
export { timeEntriesApi } from './time-entries.js';
export type { TimeEntryListParams } from './time-entries.js';
export { witnessesApi } from './witnesses.js';
export { clientProfileApi } from './client-profile.js';
export type { ClientDocumentListParams, InvoiceListParams } from './client-profile.js';
export { portalApi, portalAuthApi } from './portal.js';
export type { PortalClientSession } from './portal.js';
export { portalMessagesApi, portalThreadsApi } from './portal-messages.js';
export { evidenceApi } from './evidence.js';
