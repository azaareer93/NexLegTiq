import { AI_FEEDBACK_REASONS, AI_JOB_STATUSES, AI_SOURCE_TYPES } from './ai.js';
import { COURT_REPORT_STATUSES, COURT_TYPES } from './court.js';
import {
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
import { INVOICE_PAYMENT_METHODS, INVOICE_STATUSES, RETAINER_ENTRY_KINDS } from './invoice.js';
import {
  BILLING_METHODS,
  CLIENT_TYPES,
  FILE_STATUSES,
  FILE_TEAM_ROLES,
  FILE_TYPES,
  PARTY_TYPES,
} from './legal-file.js';
import { ACCOUNT_TYPES, JURISDICTIONS, OFFICE_LANGUAGES } from './office.js';
import { PRIORITIES } from './priority.js';
import { DIGIT_STYLES, NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES } from './profile.js';
import { REMINDER_STATUSES, SESSION_OUTCOMES, SESSION_STATUSES, SESSION_TYPES } from './session.js';
import { PLATFORM_PAYMENT_METHODS, SUBSCRIPTION_STATUSES } from './subscription.js';
import { TASK_STATUSES } from './task.js';
import { TIMELINE_EVENT_TYPES } from './timeline.js';

/** D-016: enum values are UPPER_SNAKE and unique; the backend checks they equal the Prisma enums. */
describe('enum value lists', () => {
  it.each(
    Object.entries({
      JURISDICTIONS,
      ACCOUNT_TYPES,
      OFFICE_LANGUAGES,
      PRIORITIES,
      FILE_TYPES,
      FILE_STATUSES,
      CLIENT_TYPES,
      FILE_TEAM_ROLES,
      PARTY_TYPES,
      BILLING_METHODS,
      COURT_TYPES,
      COURT_REPORT_STATUSES,
      SESSION_TYPES,
      SESSION_OUTCOMES,
      SESSION_STATUSES,
      REMINDER_STATUSES,
      TASK_STATUSES,
      INVOICE_STATUSES,
      INVOICE_PAYMENT_METHODS,
      RETAINER_ENTRY_KINDS,
      DOCUMENT_TYPES,
      DOCUMENT_STATUSES,
      OCR_STATUSES,
      DOCUMENT_LANGUAGES,
      CLIENT_UPLOAD_STATUSES,
      PORTAL_THREAD_STATUSES,
      FOLDER_SYSTEM_KEYS,
      TEMPLATE_CATEGORIES,
      TRANSCRIPT_STATUSES,
      VOICE_NOTE_STATUSES,
      INGESTED_EMAIL_STATUSES,
      EMAIL_QUARANTINE_REASONS,
      EMAIL_ATTACHMENT_STATUSES,
      SUBSCRIPTION_STATUSES,
      PLATFORM_PAYMENT_METHODS,
      DIGIT_STYLES,
      NOTIFICATION_CATEGORIES,
      NOTIFICATION_TYPES,
      AI_SOURCE_TYPES,
      AI_FEEDBACK_REASONS,
      AI_JOB_STATUSES,
      TIMELINE_EVENT_TYPES,
    }),
  )('%s should hold unique UPPER_SNAKE values', (_name, values) => {
    expect(values.length).toBeGreaterThan(0);
    expect(values.filter((value) => !/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(value))).toEqual([]);
    expect(new Set(values).size).toBe(values.length);
  });

  it('should include CRIMINAL among the file types (D-034)', () => {
    expect(FILE_TYPES).toContain('CRIMINAL');
  });
});
