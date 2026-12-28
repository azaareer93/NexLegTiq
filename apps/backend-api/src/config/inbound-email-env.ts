import { z } from 'zod';

/** Email ingestion (MVP-198, D-300), part of the backend env contract (`env.schema.ts`). */
export const INBOUND_EMAIL_ENV = {
  // Off until the domain and the Mailgun EU route exist (MVP-204): the webhook and the file addresses answer 404.
  INBOUND_EMAIL_ENABLED: z.stringbool().default(false),
  // The subdomain Mailgun receives for (MX records point at Mailgun EU), e.g. `in.example.com`; files get
  // `f-<token>@<domain>`.
  INBOUND_EMAIL_DOMAIN: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'not a domain name')
    .optional(),
  // Mailgun's "HTTP webhook signing key" (Sending → Webhooks): signs every forwarded message (HMAC-SHA256).
  MAILGUN_WEBHOOK_SIGNING_KEY: z.string().trim().min(16).optional(),
};

type InboundEmailEnv = z.output<z.ZodObject<typeof INBOUND_EMAIL_ENV>>;

/** Switched on, the domain and the signing key are both required. */
export const inboundEmailConfigured = (env: InboundEmailEnv): boolean =>
  !env.INBOUND_EMAIL_ENABLED ||
  (env.INBOUND_EMAIL_DOMAIN !== undefined && env.MAILGUN_WEBHOOK_SIGNING_KEY !== undefined);

export const INBOUND_EMAIL_ISSUE = {
  message: 'INBOUND_EMAIL_DOMAIN and MAILGUN_WEBHOOK_SIGNING_KEY are required when enabled',
  path: ['INBOUND_EMAIL_ENABLED'],
};

/** The intake settings the app uses, or null while switched off (or, defensively, not configured). */
export function inboundEmailOf(
  env: InboundEmailEnv,
): { readonly domain: string; readonly signingKey: string } | null {
  const { INBOUND_EMAIL_ENABLED, INBOUND_EMAIL_DOMAIN, MAILGUN_WEBHOOK_SIGNING_KEY } = env;
  if (!INBOUND_EMAIL_ENABLED || !INBOUND_EMAIL_DOMAIN || !MAILGUN_WEBHOOK_SIGNING_KEY) return null;
  return { domain: INBOUND_EMAIL_DOMAIN, signingKey: MAILGUN_WEBHOOK_SIGNING_KEY };
}
