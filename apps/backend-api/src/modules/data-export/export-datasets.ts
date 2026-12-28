import type { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';

/** The audit rows an export carries: the newest ones (an office's whole history can be millions of rows). */
const AUDIT_ROWS = 50_000;
type Db = PrismaService['db'];
export type Rows = readonly Record<string, unknown>[];
/** One `data/<name>.json` file: the model it holds and how its rows are read, in the office's tenant context. */
export interface Dataset {
  readonly model: Prisma.ModelName;
  readonly load: (db: Db, officeId: string) => Promise<Rows>;
}
const rows = <T extends object>(query: Promise<T[]>): Promise<Rows> =>
  query as unknown as Promise<Rows>;
/** Blind indexes (D-135) are keyed hashes for lookups inside the app: of no use outside it, so never exported. */
const NO_INDEXES = { nationalIdIndex: true, taxIdIndex: true } as const;

/**
 * Every `data/<name>.json` file of an export (D-184, D-296), read through the tenant-scoped client (never another
 * office's rows). Reference models keep only the office's own rows, not the platform's seeded ones. Encrypted columns
 * are decrypted afterwards (`ExportReveal`); storage keys, secrets and blind indexes are left out.
 */
export const EXPORT_DATASETS = {
  office: {
    model: 'Office',
    load: (db, officeId) => rows(db.office.findMany({ where: { id: officeId } })),
  },
  settings: {
    model: 'OfficeSettings',
    load: (db, officeId) => rows(db.officeSettings.findMany({ where: { officeId } })),
  },
  // Accounts without their secrets (password hash, MFA, tokens).
  users: {
    model: 'User',
    load: (db) =>
      rows(
        db.user.findMany({
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
            role: true,
            uiLanguage: true,
            isActive: true,
            lastLoginAt: true,
            createdAt: true,
          },
        }),
      ),
  },
  legalAcceptances: { model: 'LegalAcceptance', load: (db) => rows(db.legalAcceptance.findMany()) },
  clients: { model: 'Client', load: (db) => rows(db.client.findMany({ omit: NO_INDEXES })) },
  contactPersons: { model: 'ContactPerson', load: (db) => rows(db.contactPerson.findMany()) },
  files: { model: 'LegalFile', load: (db) => rows(db.legalFile.findMany()) },
  fileClients: { model: 'FileClient', load: (db) => rows(db.fileClient.findMany()) },
  fileTeam: { model: 'FileTeamMember', load: (db) => rows(db.fileTeamMember.findMany()) },
  parties: { model: 'Party', load: (db) => rows(db.party.findMany({ omit: NO_INDEXES })) },
  fileParties: { model: 'FileParty', load: (db) => rows(db.fileParty.findMany()) },
  conflicts: { model: 'ConflictOfInterest', load: (db) => rows(db.conflictOfInterest.findMany()) },
  sessions: { model: 'Session', load: (db) => rows(db.session.findMany()) },
  sessionReminders: { model: 'SessionReminder', load: (db) => rows(db.sessionReminder.findMany()) },
  sessionAttendance: {
    model: 'SessionPartyAttendance',
    load: (db) => rows(db.sessionPartyAttendance.findMany()),
  },
  publicProsecutors: {
    model: 'PublicProsecutor',
    load: (db) => rows(db.publicProsecutor.findMany()),
  },
  taskTemplates: { model: 'TaskTemplate', load: (db) => rows(db.taskTemplate.findMany()) },
  tasks: { model: 'Task', load: (db) => rows(db.task.findMany()) },
  folders: { model: 'DocumentFolder', load: (db) => rows(db.documentFolder.findMany()) },
  documents: {
    model: 'Document',
    load: (db) => rows(db.document.findMany({ omit: { storageKey: true } })),
  },
  documentVersions: {
    model: 'DocumentVersion',
    load: (db) => rows(db.documentVersion.findMany({ omit: { storageKey: true } })),
  },
  notes: { model: 'FileNote', load: (db) => rows(db.fileNote.findMany()) },
  voiceNotes: {
    model: 'VoiceNote',
    load: (db) => rows(db.voiceNote.findMany({ omit: { storageKey: true } })),
  },
  // Correspondence (D-300): staging keys left out, as for documents.
  ingestedEmails: { model: 'IngestedEmail', load: (db) => rows(db.ingestedEmail.findMany()) },
  ingestedEmailAttachments: {
    model: 'IngestedEmailAttachment',
    load: (db) => rows(db.ingestedEmailAttachment.findMany({ omit: { storageKey: true } })),
  },
  timeEntries: { model: 'TimeEntry', load: (db) => rows(db.timeEntry.findMany()) },
  invoices: { model: 'Invoice', load: (db) => rows(db.invoice.findMany()) },
  invoiceLines: { model: 'InvoiceLineItem', load: (db) => rows(db.invoiceLineItem.findMany()) },
  retainerEntries: { model: 'RetainerEntry', load: (db) => rows(db.retainerEntry.findMany()) },
  witnesses: { model: 'Witness', load: (db) => rows(db.witness.findMany()) },
  witnessStatements: {
    model: 'WitnessStatement',
    load: (db) => rows(db.witnessStatement.findMany()),
  },
  processTrackers: {
    model: 'FileProcessTracker',
    load: (db) => rows(db.fileProcessTracker.findMany()),
  },
  claims: { model: 'FileClaim', load: (db) => rows(db.fileClaim.findMany()) },
  evidenceSuggestions: {
    model: 'EvidenceSuggestion',
    load: (db) => rows(db.evidenceSuggestion.findMany()),
  },
  timeline: { model: 'CaseTimelineEvent', load: (db) => rows(db.caseTimelineEvent.findMany()) },
  aiSummaries: { model: 'AiSummary', load: (db) => rows(db.aiSummary.findMany()) },
  contractAnalyses: {
    model: 'ContractAnalysis',
    load: (db) => rows(db.contractAnalysis.findMany()),
  },
  generatedDocuments: {
    model: 'GeneratedDocument',
    load: (db) => rows(db.generatedDocument.findMany()),
  },
  portalThreads: { model: 'PortalThread', load: (db) => rows(db.portalThread.findMany()) },
  portalMessages: { model: 'PortalMessage', load: (db) => rows(db.portalMessage.findMany()) },
  clientUploads: {
    model: 'ClientUpload',
    load: (db) => rows(db.clientUpload.findMany({ omit: { storageKey: true } })),
  },
  courts: {
    model: 'Court',
    load: (db, officeId) => rows(db.court.findMany({ where: { officeId } })),
  },
  judges: {
    model: 'Judge',
    load: (db, officeId) => rows(db.judge.findMany({ where: { officeId } })),
  },
  courtProcesses: {
    model: 'LocalCourtProcess',
    load: (db, officeId) => rows(db.localCourtProcess.findMany({ where: { officeId } })),
  },
  documentTemplates: {
    model: 'DocumentTemplate',
    load: (db, officeId) => rows(db.documentTemplate.findMany({ where: { officeId } })),
  },
  auditLog: {
    model: 'AuditLog',
    load: (db) =>
      rows(
        db.auditLog.findMany({
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          take: AUDIT_ROWS,
          omit: { ipAddress: true, userAgent: true },
        }),
      ),
  },
} satisfies Record<string, Dataset>;

/**
 * The office's models that an export leaves out, and why (D-296). With `EXPORT_DATASETS` it names every tenant and
 * reference model: a new model fails the export's coverage test until it is exported or listed here.
 */
export const NOT_EXPORTED: Partial<Record<Prisma.ModelName, string>> = {
  OfficeInvitation: 'pending sign-up links (token hashes), not office data',
  RefreshToken: 'a sign-in secret',
  PasswordResetToken: 'a sign-in secret',
  EmailVerificationToken: 'a sign-in secret',
  CalendarFeed: "a user's private feed token (D-286)",
  FileEmailAddress: "a file's inbound address token (D-300): rotated, not office data",
  ClientPortalAccess:
    'portal sign-in grants; the clients, contacts and files they point at are exported',
  ClientInvitation: 'pending portal sign-up links, not office data',
  Subscription: "the office's plan with NexLegTiq, not its own data",
  PlatformPayment: "payments for the office's plan with NexLegTiq, not its own data",
  Notification: 'in-app alerts about rows that are exported themselves',
  FileNumberSequence: 'a counter',
  InvoiceNumberSequence: 'a counter',
  TimeTimer: 'a running stopwatch; its time becomes a time entry when stopped',
  DocumentText: 'text extracted from documents, which are exported themselves',
  DocumentChunk: 'search chunks derived from documents',
  FileEmbedding: 'search vectors derived from the file',
  AiJob: 'AI job bookkeeping; its results (summaries, analyses, suggestions) are exported',
  AiUsage: 'AI metering',
  AiFeedback: 'ratings of AI output given to NexLegTiq',
  OfficeExport: 'the exports themselves',
  ProductEvent: 'product analytics (D-215)',
  CourtReport: 'corrections sent to NexLegTiq about its court list (D-266)',
  RetainedInvoice: 'written only after the office is purged (D-251)',
};
