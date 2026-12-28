import type { Prisma } from '../generated/prisma/client';

/**
 * Models whose rows belong to one office (non-null `officeId`). The tenant extension (MVP-37) injects and enforces
 * `officeId` for exactly these. Every new tenant model must be added here in the same PR (.claude/rules/prisma.md).
 * Office is the tenant itself; LoginAttempt, PlatformAdmin and Plan are global by design (D-079).
 */
export const TENANT_MODELS = [
  'OfficeSettings',
  'User',
  'OfficeInvitation',
  'RefreshToken',
  // A user's private calendar subscription (D-286): looked up by token hash unscoped, then read in the user's office.
  'CalendarFeed',
  'PasswordResetToken',
  'EmailVerificationToken',
  'LegalAcceptance',
  'Subscription',
  'PlatformPayment',
  'AuditLog',
  'Notification',
  // Parents before children: tests clean up in reverse order.
  'Client',
  'ContactPerson',
  'ClientPortalAccess',
  'ClientInvitation',
  'LegalFile',
  'FileClient',
  'FileTeamMember',
  'FileNumberSequence',
  'InvoiceNumberSequence',
  'Party',
  'FileParty',
  'ConflictOfInterest',
  'CaseTimelineEvent',
  'FileNote',
  'VoiceNote',
  // Email intake (D-300): the address is looked up by its token unscoped, then everything runs in its office.
  'FileEmailAddress',
  'IngestedEmail',
  'IngestedEmailAttachment',
  'TaskTemplate',
  'Task',
  // Invoice before TimeEntry (entries point at it); lines last of the three, so cleanup deletes them first.
  'Invoice',
  'TimeEntry',
  'TimeTimer',
  'InvoiceLineItem',
  // After the files, invoices and users it points at: cleanup deletes it first.
  'RetainerEntry',
  'PublicProsecutor',
  'Session',
  'SessionReminder',
  'SessionPartyAttendance',
  'DocumentFolder',
  'Document',
  'DocumentVersion',
  'DocumentText',
  'DocumentChunk',
  'FileEmbedding',
  'AiJob',
  'AiUsage',
  'AiSummary',
  'AiFeedback',
  'ContractAnalysis',
  'Witness',
  'WitnessStatement',
  // After files and documents; suggestions after their claims, so cleanup deletes them first (D-281).
  'FileClaim',
  'EvidenceSuggestion',
  'OfficeExport',
  // After files, clients and documents: cleanup deletes it first (D-187).
  'ClientUpload',
  // Threads before their messages: cleanup deletes the messages first.
  'PortalThread',
  'PortalMessage',
  // After files, documents and users: cleanup deletes it first (D-283).
  'GeneratedDocument',
  // Product analytics (D-215): written unscoped by office id, read by the platform realm as counts.
  'ProductEvent',
  // Written by the office, resolved by the platform admin (D-266).
  'CourtReport',
  // A purged office's issued invoices (D-251): written and deleted only by the purge job, by office id.
  'RetainedInvoice',
  // A file's court process (D-273): after the files it points at.
  'FileProcessTracker',
] as const satisfies readonly Prisma.ModelName[];

export type TenantModel = (typeof TENANT_MODELS)[number];

/**
 * Reference models (D-037, D-115): `officeId` null = a platform row (seeded) every office reads, set = an office's own
 * row. The tenant extension lets an office read both and write only its own.
 */
export const REFERENCE_MODELS = [
  'Court',
  'Judge',
  'LocalCourtProcess',
  'DocumentTemplate',
] as const satisfies readonly Prisma.ModelName[];

/**
 * To-one relations into reference models that a database trigger keeps visible to the row's office (migration
 * add_courts_judges_prosecutors, add_sessions). Includes through them are not filtered; a new one needs its trigger first (D-115).
 */
export const TRUSTED_REFERENCE_RELATIONS = [
  'LegalFile.court',
  'LegalFile.judge',
  'Judge.court',
  // Trigger of migration add_sessions.
  'Session.court',
  'Session.judge',
];
