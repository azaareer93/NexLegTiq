import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * How old a signed post may be (D-300). Mailgun signs `timestamp + token` once per message and re-sends the same
 * signature when it retries a failed post over several hours, so the window covers its retries; replays inside it are
 * stopped by the token cache and the Message-Id dedupe.
 */
export const SIGNATURE_MAX_AGE_SECONDS = 12 * 60 * 60;
/** Clock skew tolerated for a timestamp in the future. */
const MAX_SKEW_SECONDS = 5 * 60;

export interface MailgunSignature {
  readonly timestamp?: string | undefined;
  readonly token?: string | undefined;
  readonly signature?: string | undefined;
}

export type SignatureVerdict = 'valid' | 'missing' | 'stale' | 'invalid';

/**
 * Mailgun's webhook signature (documentation.mailgun.com, "Securing webhooks"): HMAC-SHA256 of `timestamp + token` with
 * the HTTP webhook signing key, hex encoded. Compared in constant time; a timestamp outside the window is stale.
 */
export function verifyMailgunSignature(
  fields: MailgunSignature,
  signingKey: string,
  nowMs: number = Date.now(),
): SignatureVerdict {
  const { timestamp, token, signature } = fields;
  if (!timestamp || !token || !signature) return 'missing';
  if (!wellFormed(timestamp, token, signature)) return 'invalid';
  const expected = createHmac('sha256', signingKey)
    .update(timestamp + token)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return 'invalid';
  const age = Math.floor(nowMs / 1000) - Number(timestamp);
  if (age > SIGNATURE_MAX_AGE_SECONDS || age < -MAX_SKEW_SECONDS) return 'stale';
  return 'valid';
}

function wellFormed(timestamp: string, token: string, signature: string): boolean {
  return /^\d{1,12}$/.test(timestamp) && /^[0-9a-f]{64}$/i.test(signature) && token.length <= 256;
}

/** Signs like Mailgun does: test fixtures and the local signed-sample script. */
export function signMailgun(signingKey: string, timestamp: string, token: string): string {
  return createHmac('sha256', signingKey)
    .update(timestamp + token)
    .digest('hex');
}
