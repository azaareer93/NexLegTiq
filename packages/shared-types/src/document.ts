/** Kinds of document (domain-model.md#documents--ocr). Mirrors the Prisma enum; labels: `enums.documentType.<VALUE>`. */
export const DOCUMENT_TYPES = [
  'PLEADING',
  'EVIDENCE',
  'CONTRACT_DRAFT',
  'FINAL_CONTRACT',
  'WILL',
  'NDA',
  'COURT_ORDER',
  'JUDGMENT',
  'CLIENT_INSTRUCTION',
  'INVOICE',
  'LEGAL_NOTICE',
  'DEMAND_LETTER',
  'POWER_OF_ATTORNEY',
  'CORRESPONDENCE',
  'OTHER',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Processing state of a document. Mirrors the Prisma enum; labels: `enums.documentStatus.<VALUE>`. */
export const DOCUMENT_STATUSES = [
  'UPLOADED',
  'SCANNING',
  'PROCESSING',
  'READY',
  'FAILED',
  'QUARANTINED',
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** Text extraction state. Mirrors the Prisma enum; labels: `enums.ocrStatus.<VALUE>`. */
export const OCR_STATUSES = ['NOT_NEEDED', 'PENDING', 'DONE', 'FAILED'] as const;
export type OcrStatus = (typeof OCR_STATUSES)[number];

/** Language of a document's text. Mirrors the Prisma enum; labels: `enums.documentLanguage.<VALUE>`. */
export const DOCUMENT_LANGUAGES = ['AR', 'EN', 'MIXED'] as const;
export type DocumentLanguage = (typeof DOCUMENT_LANGUAGES)[number];

/**
 * The default folders of every file, in display order (D-119). Mirrors the Prisma enum; a system folder's name is the
 * label `enums.folderSystemKey.<VALUE>`, never stored.
 */
export const FOLDER_SYSTEM_KEYS = [
  'PLEADINGS',
  'EVIDENCE',
  'COURT_ORDERS',
  'CONTRACTS',
  'CORRESPONDENCE',
  'CLIENT_UPLOADS',
] as const;
export type FolderSystemKey = (typeof FOLDER_SYSTEM_KEYS)[number];

/** Where a portal upload stands (D-187). Mirrors the Prisma enum; labels: `enums.clientUploadStatus.<VALUE>`. */
export const CLIENT_UPLOAD_STATUSES = [
  'SCANNING',
  'PENDING_REVIEW',
  'ACCEPTED',
  'REJECTED',
  'QUARANTINED',
  'FAILED',
] as const;
export type ClientUploadStatus = (typeof CLIENT_UPLOAD_STATUSES)[number];

/** Where a voice note's malware scan stands (D-291): playable only when READY. Mirrors the Prisma enum; labels: `enums.voiceNoteStatus.<VALUE>`. */
export const VOICE_NOTE_STATUSES = ['SCANNING', 'READY', 'QUARANTINED', 'FAILED'] as const;
export type VoiceNoteStatus = (typeof VOICE_NOTE_STATUSES)[number];

/** An email sent to a file's address (D-300): RECEIVED until the sender rule runs. Mirrors the Prisma enum; labels: `enums.ingestedEmailStatus.<VALUE>`. */
export const INGESTED_EMAIL_STATUSES = ['RECEIVED', 'ACCEPTED', 'QUARANTINED', 'DROPPED'] as const;
export type IngestedEmailStatus = (typeof INGESTED_EMAIL_STATUSES)[number];

/** Why the sender rule held an email (D-300). Mirrors the Prisma enum; labels: `enums.emailQuarantineReason.<VALUE>`. */
export const EMAIL_QUARANTINE_REASONS = [
  'UNKNOWN_SENDER',
  'UNVERIFIED_SENDER',
  'SPAM',
  'FILE_ARCHIVED',
] as const;
export type EmailQuarantineReason = (typeof EMAIL_QUARANTINE_REASONS)[number];

/** An ingested email's attachment (D-300): STORED until the email is accepted, then IMPORTED as a document. Mirrors the Prisma enum. */
export const EMAIL_ATTACHMENT_STATUSES = ['STORED', 'IMPORTED', 'SKIPPED', 'DISCARDED'] as const;
export type EmailAttachmentStatus = (typeof EMAIL_ATTACHMENT_STATUSES)[number];

/** A voice note's transcript (D-291): NONE until transcription exists; that story adds its own states. Mirrors the Prisma enum. */
/**
 * A voice note's transcript (D-291, D-298): NONE until someone asks; PENDING while the job runs; DONE with the text (editable);
 * FAILED with the job's error code (it can be asked again). Mirrors the Prisma enum.
 */
export const TRANSCRIPT_STATUSES = ['NONE', 'PENDING', 'DONE', 'FAILED'] as const;
export type TranscriptStatus = (typeof TRANSCRIPT_STATUSES)[number];

/** A portal conversation (D-280): CLOSED is read-only for both sides. Mirrors the Prisma enum. */
export const PORTAL_THREAD_STATUSES = ['OPEN', 'CLOSED'] as const;
export type PortalThreadStatus = (typeof PORTAL_THREAD_STATUSES)[number];

/** Kinds of document template (MVP-188). Mirrors the Prisma enum; labels: `enums.templateCategory.<VALUE>`. */
export const TEMPLATE_CATEGORIES = [
  'NDA',
  'EMPLOYMENT',
  'RENTAL',
  'LEGAL_NOTICE',
  'POA',
  'COMPANY_FORMATION',
  'DEMAND_LETTER',
  'WILL',
  'OTHER',
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];
