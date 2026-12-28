import {
  EMAIL_ATTACHMENT_STATUSES,
  EMAIL_QUARANTINE_REASONS,
  INGESTED_EMAIL_STATUSES,
} from '@nexlegtiq/shared-types';
import { z } from 'zod';

/**
 * A file's inbound address (MVP-198, D-300): mail forwarded or copied to it lands in the file's correspondence. `enabled`
 * is false while the deployment has email intake switched off (no domain yet); then `address` is null.
 */
export const FileEmailAddressSchema = z.object({
  enabled: z.boolean(),
  address: z.email().nullable(),
  /** When the OM last replaced the address (the old one stopped at once); null if never. */
  rotatedAt: z.iso.datetime().nullable(),
  /** The caller may replace it (OM). */
  canRotate: z.boolean(),
});
export type FileEmailAddress = z.infer<typeof FileEmailAddressSchema>;

/** An attachment of an ingested email: a link to its document once IMPORTED; SKIPPED ones say why (an error code). */
export const IngestedEmailAttachmentSchema = z.object({
  id: z.uuid(),
  filename: z.string(),
  sizeBytes: z.number().int().min(0),
  status: z.enum(EMAIL_ATTACHMENT_STATUSES),
  /** VAL-005 type, VAL-006 size, VAL-001 too many, AUTH-103 storage quota. */
  skipReason: z.string().nullable(),
  documentId: z.uuid().nullable(),
});
export type IngestedEmailAttachment = z.infer<typeof IngestedEmailAttachmentSchema>;

/** One email of a file's correspondence, or of the OM's quarantine (`file` set there). */
export const IngestedEmailSchema = z.object({
  id: z.uuid(),
  status: z.enum(INGESTED_EMAIL_STATUSES),
  quarantineReason: z.enum(EMAIL_QUARANTINE_REASONS).nullable(),
  fromAddress: z.string(),
  fromName: z.string().nullable(),
  subject: z.string(),
  sentAt: z.iso.datetime().nullable(),
  receivedAt: z.iso.datetime(),
  /** The body was removed after 90 days (ops-security.md); attachments stay as documents. */
  bodyRemoved: z.boolean(),
  /** The office user who sent it, when the From address is one. */
  sender: z.object({ id: z.uuid(), fullName: z.string() }).nullable(),
  attachments: z.array(IngestedEmailAttachmentSchema),
  file: z.object({ id: z.uuid(), fileNumber: z.string(), title: z.string() }).nullable(),
});
export type IngestedEmail = z.infer<typeof IngestedEmailSchema>;

/** One email with its plain-text body (never HTML); `bodyText` null once removed or dropped. */
export const IngestedEmailDetailSchema = IngestedEmailSchema.extend({
  toAddresses: z.array(z.string()),
  ccAddresses: z.array(z.string()),
  bodyText: z.string().nullable(),
  /** DKIM or SPF passed at the provider, and its spam verdict (D-300): why a quarantined email was held. */
  senderVerified: z.boolean(),
  spamFlagged: z.boolean(),
});
export type IngestedEmailDetail = z.infer<typeof IngestedEmailDetailSchema>;

/** `POST /inbound-email/mailgun` (the provider's webhook): how many file correspondence entries it created. */
export const InboundEmailReceiptSchema = z.object({ accepted: z.number().int().min(0) });
export type InboundEmailReceipt = z.infer<typeof InboundEmailReceiptSchema>;
