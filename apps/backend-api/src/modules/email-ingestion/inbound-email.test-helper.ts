import { randomBytes } from 'node:crypto';

import type { Test } from 'supertest';

import { signMailgun } from './mailgun-signature';

/** A minimal valid PDF: the documents' sniffing accepts it (D-126). */
export const SAMPLE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

export interface SampleMessage {
  readonly to: string;
  readonly from: string;
  readonly subject?: string;
  readonly body?: string;
  readonly messageId?: string;
  /** DKIM signed by the From domain and checked Pass by Mailgun (an office user's real mail); false = no signature. */
  readonly dkim?: boolean;
  readonly spam?: boolean;
  readonly attachments?: readonly { readonly filename: string; readonly content: Buffer }[];
  /** Seconds added to the signature's timestamp (negative = older). */
  readonly signedAgo?: number;
  readonly token?: string;
}

const DEFAULT_SUBJECT = 'Hearing moved';
const DEFAULT_BODY = 'The hearing moved to Monday.\nBest,\nLayla';

/** `message-headers` as Mailgun sends them, with its DKIM and spam verdicts. */
function headersOf(message: SampleMessage): [string, string][] {
  const domain = message.from.slice(message.from.lastIndexOf('@') + 1).replace(/>.*$/, '');
  const dkim: [string, string][] = [
    ['DKIM-Signature', `v=1; a=rsa-sha256; d=${domain}; s=s1; b=abc`],
    ['X-Mailgun-Dkim-Check-Result', 'Pass'],
  ];
  return [
    ['Message-Id', `<${message.messageId ?? randomBytes(8).toString('hex')}@${domain}>`],
    ['Date', 'Mon, 28 Dec 2026 09:30:00 +0200'],
    ['From', message.from],
    ['To', message.to],
    ['Subject', message.subject ?? DEFAULT_SUBJECT],
    ...(message.dkim === false ? [] : dkim),
    ['X-Mailgun-Spf', 'Neutral'],
    ['X-Mailgun-Sflag', message.spam ? 'Yes' : 'No'],
  ];
}

/**
 * Fills a supertest request with what Mailgun's Routes `forward()` posts (D-300): the parsed message, the
 * `message-headers` JSON and a signature made with `signingKey`, as the provider would. Returns the signature fields so
 * a test can replay or tamper with them.
 */
export function mailgunPost(req: Test, signingKey: string, message: SampleMessage) {
  const timestamp = String(Math.floor(Date.now() / 1000) - (message.signedAgo ?? 0));
  const token = message.token ?? randomBytes(25).toString('hex');
  const signature = signMailgun(signingKey, timestamp, token);
  const headers = headersOf(message);
  let filled = req
    .field('recipient', message.to)
    .field('sender', message.from)
    .field('from', message.from)
    .field('subject', message.subject ?? DEFAULT_SUBJECT)
    .field('body-plain', message.body ?? DEFAULT_BODY)
    .field('message-headers', JSON.stringify(headers))
    .field('attachment-count', String(message.attachments?.length ?? 0));
  for (const [index, attachment] of (message.attachments ?? []).entries()) {
    filled = filled.attach(`attachment-${index + 1}`, attachment.content, {
      filename: attachment.filename,
      contentType: 'application/octet-stream',
    });
  }
  // As Mailgun sends them: after the message.
  filled = filled.field('timestamp', timestamp).field('token', token).field('signature', signature);
  return { req: filled, timestamp, token, signature };
}
