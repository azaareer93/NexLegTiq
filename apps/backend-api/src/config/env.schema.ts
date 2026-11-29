import { z } from 'zod';

import { AI_ENV, AI_PROVIDER_ENV } from './ai-env';
import { parseIpEntry } from './ip-entry';
import { MONITORING_ENV } from './monitoring-env';
import { RECEIPT_ENV } from './receipt-env';

const port = z.coerce.number().int().min(1).max(65_535);
const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);
// `cors` compares exact origins, so normalise "https://app.example.com/" to "https://app.example.com".
const origin = z.url().transform((url) => new URL(url).origin);
const required = z.string().trim().min(1);
// Connection URLs carry credentials: Zod's URL issues never echo the input, so a bad value is never logged.
const databaseUrl = z.url({ protocol: /^postgres(ql)?$/ });
const redisUrl = z.url({ protocol: /^rediss?$/ });
// Documented dev/CI credentials (compose.dev.yml, .env.example, ci.yml): a production boot with one of them is a mistake.
const PLACEHOLDER_SECRET = /^(nexlegtiq|nexlegtiq-dev-only|ci-only-.*|change-me.*)$/;
const TLS_SSLMODES = new Set(['require', 'verify-ca', 'verify-full']);

/**
 * Environment contract of backend-api (HTTP + worker). Boot fails on invalid env. Unknown keys are ignored.
 * Every variable here must also be documented in `.env.example`. Backing services have no defaults (fail closed):
 * locally they come from `.env` (copy of `.env.example`, matching `docker/compose.dev.yml`), in CI from the workflow.
 */
const EnvObject = z.object({
  // Fail closed: an unset NODE_ENV behaves like production (Swagger off, no pretty logs). .env.example sets development.
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  HOST: z.string().trim().min(1).default('localhost'),
  PORT: port.default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: z.stringbool().default(false),
  CORS_ORIGINS: csv
    .pipe(z.array(origin))
    .default(['http://localhost:4200', 'http://localhost:4201', 'http://localhost:4202']),
  SWAGGER_ENABLED: z.stringbool().optional(),
  ...MONITORING_ENV,
  // Number of reverse proxies (Caddy/Traefik, D-020) in front of the API whose X-Forwarded-For is trusted. 0 = none.
  // Optional (0) outside production; production must set it, since lockout and rate limits key on the client IP.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),

  DATABASE_URL: databaseUrl,
  // Connections per process (pg pool). A search runs five group queries at once: 10 queued them at 50 users (D-240).
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  REDIS_URL: redisUrl,
  // Prefix of every BullMQ key (D-011), so environments can share a Redis without clashing.
  BULLMQ_PREFIX: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .default('nlq'),

  // S3-compatible object storage (RustFS locally, R2/S3/Spaces elsewhere — D-020, D-078).
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
  S3_REGION: required,
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Invalid bucket name'),
  S3_ACCESS_KEY_ID: required,
  S3_SECRET_ACCESS_KEY: required,
  // Local S3 servers need path-style URLs; AWS/R2 work with virtual-hosted style.
  S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  // Server-side encryption requested on every upload (D-035, D-085). AWS S3 takes AES256; R2 and RustFS encrypt at rest
  // on their own and reject or ignore the header, so they use none.
  S3_SSE: z.enum(['AES256', 'none']).default('none'),

  SMTP_HOST: required,
  SMTP_PORT: port.default(587),
  // true = implicit TLS (port 465); false = STARTTLS on 587.
  SMTP_SECURE: z.stringbool().default(false),
  // Refuse to send when STARTTLS is not offered (stops TLS stripping). Defaults to on in production; Mailpit needs off.
  SMTP_REQUIRE_TLS: z.stringbool().optional(),
  SMTP_USER: required.optional(),
  SMTP_PASSWORD: required.optional(),
  MAIL_FROM: z.email(),
  // Delivery of rendered emails (D-085): smtp (Mailpit locally, any SMTP relay) or the Resend HTTP API.
  EMAIL_PROVIDER: z.enum(['smtp', 'resend']).default('smtp'),
  RESEND_API_KEY: required.optional(),
  // Base URL of the office app, for links in emails (verify email, invitations, password reset).
  OFFICE_APP_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:4200'),

  // Base URL of the client portal, for links in its emails (invitations, password reset); the portal is its only origin
  // allowed to use the portal refresh cookie (D-158).
  CLIENT_PORTAL_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:4202'),

  CLAMAV_HOST: required,
  CLAMAV_PORT: port.default(3310),

  // HS256 key of the office access JWT (auth-rbac.md, Tokens); at least 32 characters of randomness.
  JWT_SECRET: z.string().min(32),
  // Client portal realm (D-158): its own signing secret; unset = the portal routes answer 404.
  JWT_PORTAL_SECRET: z.string().min(32).optional(),
  // Platform admin realm (D-145): its own signing secret; unset = the admin routes answer 404.
  ADMIN_JWT_SECRET: z.string().min(32).optional(),
  // The admin panel's origin(s): the only ones its cookie routes (refresh, logout) accept — an XSS on the office app or
  // the portal, also in CORS_ORIGINS, must not be able to refresh an admin session. List them in CORS_ORIGINS as well.
  ADMIN_ORIGINS: csv.pipe(z.array(origin)).default(['http://localhost:4201']),
  // Optional allow-list of the admin routes: IPs or CIDRs separated by commas or spaces (IPv4 and IPv6).
  ADMIN_IP_ALLOWLIST: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const entries = (value ?? '').split(/[\s,]+/).filter(Boolean);
      const bad = entries.find((entry) => !parseIpEntry(entry));
      if (bad === undefined) return entries;
      ctx.addIssue({ code: 'custom', message: `not an IP address or CIDR: ${bad}` });
      return z.NEVER;
    }),
  // AES-256-GCM key of the field cipher (D-056, ops-security.md): 32 random bytes as 64 hex characters.
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be 32 bytes written as 64 hexadecimal characters'),
  // Rotation (D-270): the version written as `v<n>:` with ENCRYPTION_KEY, and the earlier keys that may still be read,
  // as `<version>:<64 hex>` separated by commas, until the rotation command has re-encrypted every row.
  ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).max(999).default(1),
  ENCRYPTION_RETIRED_KEYS: z
    .string()
    .default('')
    .transform((value, ctx) => {
      const keys: { version: number; key: string }[] = [];
      for (const entry of value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)) {
        const match = /^(\d{1,3}):([0-9a-fA-F]{64})$/.exec(entry);
        if (!match) {
          ctx.addIssue({
            code: 'custom',
            message: 'each entry must be <version>:<64 hex characters>',
          });
          return z.NEVER;
        }
        keys.push({ version: Number(match[1]), key: match[2] as string });
      }
      return keys;
    }),
  // AUTH-010 after 7 unverified days, and reclaiming abandoned unverified signups (D-083). Off until verification emails
  // and resend are delivered: with no way to receive the link, enforcing it would lock out every new office.
  EMAIL_VERIFICATION_ENFORCED: z.stringbool().default(false),
  // Bull Board at /admin/queues (D-084). Unauthenticated Express middleware: local debugging only, refused in production.
  BULL_BOARD_ENABLED: z.stringbool().default(false),

  ...AI_ENV,
  // Daily platform AI cost alert (D-144): yesterday's cost of every office above this many USD emails the address below.
  AI_COST_ALERT_THRESHOLD_USD: z.coerce.number().positive().optional(),
  AI_COST_ALERT_EMAIL: z.email().optional(),
  // Text extraction worker (D-132): `ocr` queue concurrency and per-job timeout; unset = the queue policy (D-084).
  OCR_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).optional(),
  OCR_JOB_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(600_000).optional(),
  // Pages of a scanned PDF (or TIFF) run through Tesseract (D-139). About 4 s a page on a busy 2-CPU worker: the default
  // fits the 300 s attempt; raise OCR_JOB_TIMEOUT_MS with it.
  OCR_MAX_PAGES: z.coerce.number().int().min(1).max(250).default(50),
  // Google Vision fallback for hard-to-read scans (D-142): an API key restricted to the Vision API; unset = no Vision.
  GOOGLE_VISION_CREDENTIALS: required.optional(),
  GOOGLE_VISION_ENDPOINT: z.url().default('https://eu-vision.googleapis.com'),
  // Vision re-reads a scan whose Tesseract mean confidence is below this (0–100).
  OCR_VISION_MIN_CONFIDENCE: z.coerce.number().min(0).max(100).default(70),
  // USD per 1,000 pages, for the cost logged per document.
  GOOGLE_VISION_PRICE_PER_1000_PAGES: z.coerce.number().min(0).default(1.5),
  // Headless Chromium that prints invoice PDFs in the worker (D-171): the worker image installs `chromium`.
  PDF_CHROMIUM_PATH: z.string().trim().min(1).default('chromium'),
  ...RECEIPT_ENV,
  // Ask for a summary after extraction (ai-ocr.md OCR step 6); off until the document-summary story enqueues it.
  AI_AUTO_SUMMARY: z.stringbool().default(false),
});

type RawEnv = z.output<typeof EnvObject>;

/** Production-only checks: [variable, is it broken?, message]. In transit TLS 1.2+ everywhere (ops-security.md, D-078). */
const PRODUCTION_RULES: readonly (readonly [keyof RawEnv, (env: RawEnv) => boolean, string])[] = [
  [
    'DATABASE_URL',
    (env) => !TLS_SSLMODES.has(new URL(env.DATABASE_URL).searchParams.get('sslmode') ?? ''),
    'must set sslmode=require, verify-ca or verify-full in production',
  ],
  [
    'REDIS_URL',
    (env) => !env.REDIS_URL.startsWith('rediss:'),
    'must use rediss:// (TLS) in production',
  ],
  [
    'S3_ENDPOINT',
    (env) => !env.S3_ENDPOINT.startsWith('https:'),
    'must use https:// in production',
  ],
  // AWS S3 does not encrypt unless asked (D-035, D-085); R2 and other providers encrypt at rest on their own.
  [
    'S3_SSE',
    (env) =>
      new URL(env.S3_ENDPOINT).hostname.endsWith('.amazonaws.com') && env.S3_SSE !== 'AES256',
    'must be AES256 when storing on AWS S3 in production',
  ],
  // With 0 behind a proxy every client shares the proxy's IP: one attacker would lock out or throttle everyone.
  [
    'TRUST_PROXY_HOPS',
    (env) => env.TRUST_PROXY_HOPS === undefined || env.TRUST_PROXY_HOPS < 1,
    'must be set to the number of reverse proxies (>= 1) in production',
  ],
  [
    'OFFICE_APP_URL',
    (env) => !env.OFFICE_APP_URL.startsWith('https:'),
    'must use https:// in production (links in emails)',
  ],
  [
    'CLIENT_PORTAL_URL',
    (env) => env.JWT_PORTAL_SECRET !== undefined && !env.CLIENT_PORTAL_URL.startsWith('https:'),
    'must use https:// in production (links in emails, the portal cookie origin)',
  ],
  [
    'ADMIN_ORIGINS',
    (env) =>
      env.ADMIN_JWT_SECRET !== undefined &&
      env.ADMIN_ORIGINS.some((value) => !value.startsWith('https:')),
    'must be https:// origins of the admin panel in production',
  ],
  [
    'BULL_BOARD_ENABLED',
    (env) => env.BULL_BOARD_ENABLED,
    'must be false in production until platform-admin auth guards it',
  ],
  // The dev/CI key is one repeated digit (.env.example, ci.yml); a real key never is.
  [
    'ENCRYPTION_KEY',
    (env) => /^(.)\1*$/.test(env.ENCRYPTION_KEY),
    'uses a documented dev/CI placeholder key',
  ],
  [
    'AI_PRIMARY_PROVIDER',
    (env) => env.AI_PRIMARY_PROVIDER === 'fake' || env.AI_FALLBACK_PROVIDER === 'fake',
    'must not use the fake AI provider in production',
  ],
  [
    'AI_RESEARCH_PROVIDER',
    (env) => env.AI_RESEARCH_PROVIDER === 'fake',
    'must not use the fake research provider in production',
  ],
  [
    'GOOGLE_VISION_ENDPOINT',
    // The key and unredacted scans go there (D-142): only Google's own hosts.
    (env) =>
      !env.GOOGLE_VISION_ENDPOINT.startsWith('https:') ||
      !new URL(env.GOOGLE_VISION_ENDPOINT).hostname.endsWith('.googleapis.com'),
    'must be an https://*.googleapis.com endpoint in production',
  ],
  [
    'SMTP_REQUIRE_TLS',
    (env) => env.SMTP_REQUIRE_TLS === false && !env.SMTP_SECURE,
    'must not be false in production unless SMTP_SECURE is true',
  ],
];

/** Credentials that must not be the documented dev/CI placeholders in production. */
const secretsOf = (env: RawEnv): Record<string, string> => ({
  DATABASE_URL: decodeURIComponent(new URL(env.DATABASE_URL).password),
  S3_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY,
  JWT_SECRET: env.JWT_SECRET,
  ADMIN_JWT_SECRET: env.ADMIN_JWT_SECRET ?? '',
  JWT_PORTAL_SECRET: env.JWT_PORTAL_SECRET ?? '',
  SMTP_PASSWORD: env.SMTP_PASSWORD ?? '',
  RESEND_API_KEY: env.RESEND_API_KEY ?? '',
  OPENAI_API_KEY: env.OPENAI_API_KEY ?? '',
  GEMINI_API_KEY: env.GEMINI_API_KEY ?? '',
  PERPLEXITY_API_KEY: env.PERPLEXITY_API_KEY ?? '',
  GOOGLE_VISION_CREDENTIALS: env.GOOGLE_VISION_CREDENTIALS ?? '',
});

/** Every variable the backend reads; `.env.example` must document each of them (asserted in env.schema.spec.ts). */
export const ENV_KEYS = Object.keys(EnvObject.shape);

export const EnvSchema = EnvObject.refine(
  (env) => !(env.NODE_ENV === 'production' && env.LOG_PRETTY),
  {
    message: 'LOG_PRETTY must be false in production (pino-pretty is a dev dependency)',
    path: ['LOG_PRETTY'],
  },
)
  .refine((env) => env.EMAIL_PROVIDER !== 'resend' || env.RESEND_API_KEY !== undefined, {
    message: 'RESEND_API_KEY is required when EMAIL_PROVIDER=resend',
    path: ['RESEND_API_KEY'],
  })
  .superRefine((env, ctx) => {
    // Each configured provider needs its key and model; a fallback must differ from the primary.
    const providers = [env.AI_PRIMARY_PROVIDER, env.AI_FALLBACK_PROVIDER, env.AI_RESEARCH_PROVIDER];
    for (const provider of new Set(providers)) {
      const needs = AI_PROVIDER_ENV[provider] ?? [];
      for (const key of needs) {
        if (env[key] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `is required for the ${provider} AI provider`,
          });
        }
      }
    }
    if (
      env.AI_FALLBACK_PROVIDER !== 'none' &&
      env.AI_FALLBACK_PROVIDER === env.AI_PRIMARY_PROVIDER
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['AI_FALLBACK_PROVIDER'],
        message: 'must differ from the primary',
      });
    }
  })
  .refine(
    (env) =>
      (env.AI_COST_ALERT_THRESHOLD_USD === undefined) === (env.AI_COST_ALERT_EMAIL === undefined),
    {
      message: 'AI_COST_ALERT_THRESHOLD_USD and AI_COST_ALERT_EMAIL are set together',
      path: ['AI_COST_ALERT_EMAIL'],
    },
  )
  .refine((env) => env.ADMIN_JWT_SECRET !== env.JWT_SECRET, {
    message: 'must differ from JWT_SECRET (an office token must never pass as an admin one)',
    path: ['ADMIN_JWT_SECRET'],
  })
  .refine(
    (env) =>
      env.JWT_PORTAL_SECRET === undefined ||
      (env.JWT_PORTAL_SECRET !== env.JWT_SECRET && env.JWT_PORTAL_SECRET !== env.ADMIN_JWT_SECRET),
    {
      message:
        'must differ from JWT_SECRET and ADMIN_JWT_SECRET (an office or admin token must never pass as a portal one)',
      path: ['JWT_PORTAL_SECRET'],
    },
  )
  // A retired key is an older version and another key: otherwise a value could be read with the wrong one (D-270).
  .refine(
    (env) =>
      env.ENCRYPTION_RETIRED_KEYS.every(
        ({ version, key }) =>
          version < env.ENCRYPTION_KEY_VERSION &&
          key.toLowerCase() !== env.ENCRYPTION_KEY.toLowerCase(),
      ) &&
      new Set(env.ENCRYPTION_RETIRED_KEYS.map(({ version }) => version)).size ===
        env.ENCRYPTION_RETIRED_KEYS.length,
    {
      message:
        'each retired key needs its own version below ENCRYPTION_KEY_VERSION and must differ from ENCRYPTION_KEY',
      path: ['ENCRYPTION_RETIRED_KEYS'],
    },
  )
  .refine((env) => (env.SMTP_USER === undefined) === (env.SMTP_PASSWORD === undefined), {
    message: 'SMTP_USER and SMTP_PASSWORD must be set together',
    path: ['SMTP_PASSWORD'],
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    // Messages never echo values: URLs carry credentials.
    for (const [path, broken, message] of PRODUCTION_RULES) {
      if (broken(env)) ctx.addIssue({ code: 'custom', path: [path], message });
    }
    for (const [key, value] of Object.entries(secretsOf(env))) {
      if (PLACEHOLDER_SECRET.test(value)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'uses a documented dev/CI placeholder credential',
        });
      }
    }
  })
  .transform((env) => ({
    ...env,
    // Swagger defaults to on outside production (api-conventions.md).
    SWAGGER_ENABLED: env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production',
    SMTP_REQUIRE_TLS: env.SMTP_REQUIRE_TLS ?? env.NODE_ENV === 'production',
    TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS ?? 0,
  }));

export type Env = z.output<typeof EnvSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
  return result.data;
}
