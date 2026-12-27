import { randomUUID } from 'node:crypto';

import { CALENDAR_FEED_RESOURCES } from './tenant-isolation.calendar-feed';
import { CONTRACT_ANALYSIS_RESOURCES } from './tenant-isolation.contract-analysis';
import { EMBEDDING_RESOURCES } from './tenant-isolation.embeddings';
import { EVIDENCE_RESOURCES } from './tenant-isolation.evidence';
import {
  aiFeedbackIn,
  aiJobIn,
  aiSummaryIn,
  aiUsageIn,
  attendanceIn,
  clientIn,
  documentIn,
  documentTextIn,
  fileIn,
  INVOICE_RESOURCES,
  folderIn,
  PORTAL_RESOURCES,
  noteIn,
  notificationIn,
  partyIn,
  reminderIn,
  sessionIn,
  soon,
  timeEntryIn,
  timerIn,
  versionIn,
  statementIn,
  witnessIn,
} from './tenant-isolation.fixtures';
import { PLATFORM_RESOURCES } from './tenant-isolation.platform';
import { PORTAL_MESSAGE_RESOURCES } from './tenant-isolation.portal-messages';
import { VOICE_NOTE_RESOURCES } from './tenant-isolation.voice-notes';
import type { TenantModel } from './tenant-models';
import type { PrismaClient } from '../generated/prisma/client';

/** One office seeded for isolation tests, with the rows other tenant rows need to reference. */
export interface SeededOffice {
  readonly officeId: string;
  readonly userId: string;
  readonly planId: string;
}

/**
 * One entry per tenant model (asserted against TENANT_MODELS). `create` makes a row in the given office with the raw
 * client; `update` is a harmless change used to prove another office's row cannot be touched.
 * `http` lists the resource's endpoints once it has any; tenant-isolation.int.spec.ts then also checks
 * list/get/update/delete → 404 RES-001 for the other office, calling as the seeded user with
 * `bearerFor(app.get(JwtService), { ...office, role: 'OFFICE_MANAGER' })` from modules/auth/auth.test-helper.ts.
 */
export interface TenantResource {
  readonly model: TenantModel;
  create(db: PrismaClient, office: SeededOffice): Promise<{ id: string }>;
  readonly update: Record<string, unknown>;
  readonly http?: { readonly list: string; readonly item: (id: string) => string };
}

export const TENANT_ISOLATION_MATRIX: readonly TenantResource[] = [
  ...PORTAL_RESOURCES,
  ...CALENDAR_FEED_RESOURCES,
  ...PORTAL_MESSAGE_RESOURCES,
  ...INVOICE_RESOURCES,
  ...EVIDENCE_RESOURCES,
  ...PLATFORM_RESOURCES,
  {
    model: 'OfficeSettings',
    create: (db, { officeId }) => db.officeSettings.create({ data: { officeId } }),
    update: { sessionIdleMinutes: 45 },
  },
  {
    model: 'User',
    create: (db, { officeId }) =>
      db.user.create({
        data: {
          officeId,
          fullName: 'Isolation',
          email: `iso-${randomUUID()}@example.test`,
          passwordHash: '!',
          role: 'LAWYER',
        },
      }),
    update: { fullName: 'Renamed' },
  },
  {
    model: 'OfficeInvitation',
    create: (db, { officeId, userId }) =>
      db.officeInvitation.create({
        data: {
          officeId,
          invitedById: userId,
          email: `invite-${randomUUID()}@example.test`,
          role: 'LAWYER',
          tokenHash: randomUUID(),
          expiresAt: soon(),
        },
      }),
    update: { message: 'changed' },
  },
  {
    model: 'RefreshToken',
    create: (db, { officeId, userId }) =>
      db.refreshToken.create({
        data: {
          officeId,
          userId,
          familyId: randomUUID(),
          tokenHash: randomUUID(),
          expiresAt: soon(),
        },
      }),
    update: { userAgent: 'changed' },
  },
  {
    model: 'PasswordResetToken',
    create: (db, { officeId, userId }) =>
      db.passwordResetToken.create({
        data: { officeId, userId, tokenHash: randomUUID(), expiresAt: soon() },
      }),
    update: { usedAt: new Date() },
  },
  {
    model: 'EmailVerificationToken',
    create: (db, { officeId, userId }) =>
      db.emailVerificationToken.create({
        data: { officeId, userId, tokenHash: randomUUID(), expiresAt: soon() },
      }),
    update: { usedAt: new Date() },
  },
  {
    model: 'LegalAcceptance',
    create: (db, { officeId, userId }) =>
      db.legalAcceptance.create({
        data: { officeId, userId, documentType: 'TOS', version: randomUUID() },
      }),
    update: { ipAddress: '127.0.0.1' },
  },
  {
    model: 'Subscription',
    create: (db, { officeId, planId }) =>
      db.subscription.create({
        data: { officeId, planId, status: 'CANCELLED', currentPeriodStart: new Date() },
      }),
    update: { notes: 'changed' },
  },
  {
    model: 'AuditLog',
    create: (db, { officeId, userId }) =>
      db.auditLog.create({
        data: { officeId, userId, entityType: 'IsolationTest', action: 'VIEW' },
      }),
    update: { userAgent: 'changed' },
  },
  { model: 'Notification', create: notificationIn, update: { readAt: new Date() } },
  {
    model: 'Client',
    create: clientIn,
    update: { phone: '0599000000' },
    http: { list: 'clients', item: (id) => `clients/${id}` },
  },
  {
    model: 'ContactPerson',
    create: async (db, office) =>
      db.contactPerson.create({
        data: {
          officeId: office.officeId,
          clientId: (await clientIn(db, office)).id,
          fullName: 'Isolation contact',
        },
      }),
    update: { position: 'Director' },
  },
  {
    model: 'LegalFile',
    create: fileIn,
    update: { title: 'Renamed' },
    http: { list: 'cases', item: (id) => `cases/${id}` },
  },
  {
    model: 'FileClient',
    create: async (db, office) =>
      db.fileClient.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          clientId: (await clientIn(db, office)).id,
        },
      }),
    update: { isPrimary: true },
  },
  {
    model: 'FileTeamMember',
    create: async (db, office) =>
      db.fileTeamMember.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          userId: office.userId,
        },
      }),
    update: { role: 'PARALEGAL' },
  },
  {
    model: 'FileNumberSequence',
    create: (db, { officeId }) =>
      db.fileNumberSequence.create({
        data: { officeId, year: 2026, typeCode: randomUUID(), lastValue: 1 },
      }),
    update: { lastValue: 2 },
  },
  { model: 'Party', create: partyIn, update: { phone: '0599000000' } },
  {
    model: 'FileParty',
    create: async (db, office) =>
      db.fileParty.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          partyId: (await partyIn(db, office)).id,
          partyType: 'DEFENDANT',
        },
      }),
    update: { roleLabel: 'Landlord' },
  },
  {
    model: 'ConflictOfInterest',
    create: async (db, office) =>
      db.conflictOfInterest.create({
        data: {
          officeId: office.officeId,
          fileIdA: (await fileIn(db, office)).id,
          fileIdB: (await fileIn(db, office)).id,
          partyId: (await partyIn(db, office)).id,
          reason: 'ADVERSE_PARTY',
        },
      }),
    update: { resolutionNotes: 'changed' },
  },
  {
    model: 'CaseTimelineEvent',
    create: async (db, office) =>
      db.caseTimelineEvent.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          eventType: 'FILE_OPENED',
        },
      }),
    update: { sourceType: 'changed' },
  },
  { model: 'FileNote', create: noteIn, update: { pinned: true } },
  {
    model: 'TaskTemplate',
    create: (db, { officeId }) =>
      db.taskTemplate.create({
        data: { officeId, name: 'Isolation', defaultTitle: 'File the claim' },
      }),
    update: { name: 'Renamed' },
    http: { list: 'task-templates', item: (id) => `task-templates/${id}` },
  },
  {
    model: 'Task',
    create: async (db, office) =>
      db.task.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          title: 'Isolation task',
          assignedToId: office.userId,
          createdById: office.userId,
        },
      }),
    update: { title: 'Renamed' },
    http: { list: 'tasks', item: (id) => `tasks/${id}` },
  },
  {
    model: 'TimeEntry',
    create: timeEntryIn,
    update: { description: 'Renamed' },
    http: { list: 'time-entries', item: (id) => `time-entries/${id}` },
  },
  { model: 'TimeTimer', create: timerIn, update: { description: 'Changed' } },
  {
    model: 'PublicProsecutor',
    create: (db, { officeId }) =>
      db.publicProsecutor.create({ data: { officeId, fullName: 'Isolation prosecutor' } }),
    update: { fullName: 'Renamed' },
    http: { list: 'prosecutors', item: (id) => `prosecutors/${id}` },
  },
  {
    model: 'Session',
    create: (db, office) => sessionIn(db, office),
    update: { courtRoom: 'Changed' },
    // The calendar defaults to the next 31 days, which include `soon()`.
    http: { list: 'sessions', item: (id) => `sessions/${id}` },
  },
  { model: 'SessionReminder', create: reminderIn, update: { status: 'CANCELLED' } },
  { model: 'SessionPartyAttendance', create: attendanceIn, update: { attended: true } },
  // Folders are nested under their file (`cases/:id/folders`); their HTTP isolation is in folders.int.spec.ts.
  { model: 'DocumentFolder', create: folderIn, update: { name: 'Renamed' } },
  // Documents are listed per file (`cases/:id/documents`), which this matrix's fixed list path cannot express; their
  // HTTP isolation (another office's file or document → 404 on list, get, patch, delete, download) is in
  // documents.int.spec.ts.
  { model: 'Document', create: documentIn, update: { name: 'Renamed' } },
  { model: 'DocumentVersion', create: versionIn, update: { changeNote: 'Changed' } },
  { model: 'DocumentText', create: documentTextIn, update: { text: 'Changed' } },
  ...EMBEDDING_RESOURCES,
  { model: 'AiJob', create: aiJobIn, update: { status: 'RUNNING' } },
  { model: 'AiUsage', create: aiUsageIn, update: { cached: true } },
  { model: 'AiSummary', create: aiSummaryIn, update: { summary: 'Changed' } },
  { model: 'AiFeedback', create: aiFeedbackIn, update: { comment: 'Changed' } },
  ...CONTRACT_ANALYSIS_RESOURCES,
  ...VOICE_NOTE_RESOURCES,
  // Witnesses are nested under their file; their HTTP isolation is in witnesses.int.spec.ts.
  { model: 'Witness', create: witnessIn, update: { fullName: 'Renamed' } },
  { model: 'WitnessStatement', create: statementIn, update: { isUnderOath: true } },
];
