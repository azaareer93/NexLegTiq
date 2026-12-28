import type { Env } from './env.schema';
import { inboundEmailOf } from './inbound-email-env';

/** Typed, validated configuration. Inject this instead of reading `process.env`. */
export class AppConfig {
  // ES private field: invisible to JSON.stringify and util.inspect, so logging the config never prints secrets.
  readonly #env: Env;

  constructor(env: Env) {
    this.#env = env;
  }

  get nodeEnv(): Env['NODE_ENV'] {
    return this.#env.NODE_ENV;
  }

  get isProduction(): boolean {
    return this.#env.NODE_ENV === 'production';
  }

  get http(): {
    readonly host: string;
    readonly port: number;
    readonly trustProxyHops: number;
  } {
    return {
      host: this.#env.HOST,
      port: this.#env.PORT,
      trustProxyHops: this.#env.TRUST_PROXY_HOPS,
    };
  }

  get log(): { readonly level: Env['LOG_LEVEL']; readonly pretty: boolean } {
    return { level: this.#env.LOG_LEVEL, pretty: this.#env.LOG_PRETTY };
  }

  get corsOrigins(): readonly string[] {
    return this.#env.CORS_ORIGINS;
  }

  /** The office app's origin: the only one its refresh cookie answers (D-268), not the portal's or the admin panel's. */
  get officeOrigin(): string {
    return new URL(this.#env.OFFICE_APP_URL).origin;
  }

  get swaggerEnabled(): boolean {
    return this.#env.SWAGGER_ENABLED;
  }

  get metrics(): {
    readonly enabled: boolean;
    readonly host: string;
    readonly port: number;
  } {
    return {
      enabled: this.#env.METRICS_ENABLED,
      host: this.#env.METRICS_HOST,
      port: this.#env.METRICS_PORT,
    };
  }

  get errorReporting(): {
    readonly dsn: string | undefined;
    readonly environment: string;
    readonly release: string | undefined;
  } {
    return {
      dsn: this.#env.SENTRY_DSN,
      environment: this.#env.SENTRY_ENVIRONMENT ?? this.#env.NODE_ENV,
      release: this.#env.SENTRY_RELEASE,
    };
  }

  get database(): { readonly url: string; readonly poolMax: number } {
    return { url: this.#env.DATABASE_URL, poolMax: this.#env.DATABASE_POOL_MAX };
  }

  /** Years a purged office's issued invoices and anonymized audit rows are kept (D-251). */
  get retainedRecordsYears(): number {
    return this.#env.RETAINED_RECORDS_YEARS;
  }

  get bullBoardEnabled(): boolean {
    return this.#env.BULL_BOARD_ENABLED;
  }

  get redis(): { readonly url: string; readonly bullmqPrefix: string } {
    return { url: this.#env.REDIS_URL, bullmqPrefix: this.#env.BULLMQ_PREFIX };
  }

  get storage(): {
    readonly endpoint: string;
    readonly region: string;
    readonly bucket: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly forcePathStyle: boolean;
    readonly sse: 'AES256' | 'none';
  } {
    return {
      endpoint: this.#env.S3_ENDPOINT,
      region: this.#env.S3_REGION,
      bucket: this.#env.S3_BUCKET,
      accessKeyId: this.#env.S3_ACCESS_KEY_ID,
      secretAccessKey: this.#env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: this.#env.S3_FORCE_PATH_STYLE,
      sse: this.#env.S3_SSE,
    };
  }

  get mail(): {
    readonly host: string;
    readonly port: number;
    readonly secure: boolean;
    readonly requireTLS: boolean;
    readonly auth?: { readonly user: string; readonly pass: string };
    readonly from: string;
    readonly provider: 'smtp' | 'resend';
    readonly resendApiKey?: string;
    readonly officeAppUrl: string;
    readonly clientPortalUrl: string;
  } {
    const { SMTP_USER: user, SMTP_PASSWORD: pass } = this.#env;
    return {
      host: this.#env.SMTP_HOST,
      port: this.#env.SMTP_PORT,
      secure: this.#env.SMTP_SECURE,
      requireTLS: this.#env.SMTP_REQUIRE_TLS,
      ...(user !== undefined && pass !== undefined ? { auth: { user, pass } } : {}),
      from: this.#env.MAIL_FROM,
      provider: this.#env.EMAIL_PROVIDER,
      ...(this.#env.RESEND_API_KEY ? { resendApiKey: this.#env.RESEND_API_KEY } : {}),
      // Without a trailing slash, so templates can append paths.
      officeAppUrl: this.#env.OFFICE_APP_URL.replace(/\/+$/, ''),
      clientPortalUrl: this.#env.CLIENT_PORTAL_URL.replace(/\/+$/, ''),
    };
  }

  get auth(): { readonly jwtSecret: string; readonly emailVerificationEnforced: boolean } {
    return {
      jwtSecret: this.#env.JWT_SECRET,
      emailVerificationEnforced: this.#env.EMAIL_VERIFICATION_ENFORCED,
    };
  }

  /** The platform admin realm (D-145); null when `ADMIN_JWT_SECRET` is unset (its routes answer 404). */
  get admin(): {
    readonly jwtSecret: string;
    readonly ipAllowlist: readonly string[];
    readonly origins: readonly string[];
  } | null {
    const env = this.#env;
    return env.ADMIN_JWT_SECRET
      ? {
          jwtSecret: env.ADMIN_JWT_SECRET,
          ipAllowlist: env.ADMIN_IP_ALLOWLIST,
          origins: env.ADMIN_ORIGINS,
        }
      : null;
  }

  /** The client portal realm (D-158); null when `JWT_PORTAL_SECRET` is unset (its routes answer 404). */
  get portal(): { readonly jwtSecret: string; readonly origin: string } | null {
    const { JWT_PORTAL_SECRET: jwtSecret, CLIENT_PORTAL_URL: url } = this.#env;
    return jwtSecret ? { jwtSecret, origin: new URL(url).origin } : null;
  }

  /** Key of the field cipher (D-056), 32 bytes as hex. */
  get encryptionKey(): string {
    return this.#env.ENCRYPTION_KEY;
  }

  /** The field cipher's keys by version (D-270): the current one writes, retired ones are only read. */
  get encryptionKeys(): {
    readonly current: { readonly version: number; readonly key: string };
    readonly retired: readonly { readonly version: number; readonly key: string }[];
  } {
    return {
      current: { version: this.#env.ENCRYPTION_KEY_VERSION, key: this.#env.ENCRYPTION_KEY },
      retired: this.#env.ENCRYPTION_RETIRED_KEYS,
    };
  }

  get ocr(): {
    readonly concurrency?: number;
    readonly timeoutMs?: number;
    readonly maxPages: number;
    readonly autoSummary: boolean;
  } {
    const env = this.#env;
    return {
      ...(env.OCR_WORKER_CONCURRENCY ? { concurrency: env.OCR_WORKER_CONCURRENCY } : {}),
      ...(env.OCR_JOB_TIMEOUT_MS ? { timeoutMs: env.OCR_JOB_TIMEOUT_MS } : {}),
      maxPages: env.OCR_MAX_PAGES,
      autoSummary: env.AI_AUTO_SUMMARY,
    };
  }

  /** Chromium binary that prints invoice PDFs (D-171). */
  get chromiumPath(): string {
    return this.#env.PDF_CHROMIUM_PATH;
  }

  /** The company named on payment receipts (D-174). */
  get receiptIssuer(): { name: string; address: string | null; taxId: string | null } {
    return {
      name: this.#env.RECEIPT_ISSUER_NAME,
      address: this.#env.RECEIPT_ISSUER_ADDRESS ?? null,
      taxId: this.#env.RECEIPT_ISSUER_TAX_ID ?? null,
    };
  }

  /** Google Vision fallback (D-142); null when no credentials are configured. */
  get vision(): {
    readonly apiKey: string;
    readonly endpoint: string;
    readonly minConfidence: number;
    readonly pricePer1000: number;
  } | null {
    const env = this.#env;
    if (!env.GOOGLE_VISION_CREDENTIALS) return null;
    return {
      apiKey: env.GOOGLE_VISION_CREDENTIALS,
      endpoint: env.GOOGLE_VISION_ENDPOINT.replace(/\/+$/, ''),
      minConfidence: env.OCR_VISION_MIN_CONFIDENCE,
      pricePer1000: env.GOOGLE_VISION_PRICE_PER_1000_PAGES,
    };
  }

  /** Voice note transcription (D-298); null when off (`SPEECH_PROVIDER=none`). */
  get speech(): SpeechConfig | null {
    const env = this.#env;
    const common = {
      model: env.GOOGLE_SPEECH_MODEL,
      languages: { AR: env.GOOGLE_SPEECH_LANGUAGE_AR, EN: env.GOOGLE_SPEECH_LANGUAGE_EN },
      pricePerMinute: env.GOOGLE_SPEECH_PRICE_PER_MINUTE,
      maxSeconds: env.TRANSCRIPTION_MAX_SECONDS,
    };
    if (env.SPEECH_PROVIDER === 'fake') return { provider: 'fake', ...common };
    if (
      env.SPEECH_PROVIDER !== 'google' ||
      !env.GOOGLE_SPEECH_CREDENTIALS ||
      !env.GOOGLE_SPEECH_PROJECT
    ) {
      return null;
    }
    return {
      provider: 'google',
      ...common,
      google: {
        apiKey: env.GOOGLE_SPEECH_CREDENTIALS,
        project: env.GOOGLE_SPEECH_PROJECT,
        endpoint: env.GOOGLE_SPEECH_ENDPOINT.replace(/\/+$/, ''),
        location: env.GOOGLE_SPEECH_LOCATION,
      },
    };
  }

  /** Email ingestion (D-300); null while switched off. */
  get inboundEmail(): { readonly domain: string; readonly signingKey: string } | null {
    return inboundEmailOf(this.#env);
  }

  get clamav(): { readonly host: string; readonly port: number } {
    return { host: this.#env.CLAMAV_HOST, port: this.#env.CLAMAV_PORT };
  }

  get ai(): AiConfig {
    const env = this.#env;
    return {
      primary: env.AI_PRIMARY_PROVIDER,
      fallback: env.AI_FALLBACK_PROVIDER,
      openai:
        env.OPENAI_API_KEY && env.OPENAI_MODEL
          ? { apiKey: env.OPENAI_API_KEY, model: env.OPENAI_MODEL }
          : undefined,
      gemini:
        env.GEMINI_API_KEY && env.GEMINI_MODEL
          ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }
          : undefined,
      research: env.AI_RESEARCH_PROVIDER,
      perplexity:
        env.PERPLEXITY_API_KEY && env.PERPLEXITY_MODEL
          ? { apiKey: env.PERPLEXITY_API_KEY, model: env.PERPLEXITY_MODEL }
          : undefined,
      maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
      temperature: env.AI_TEMPERATURE,
      timeoutMs: env.AI_TIMEOUT_MS,
      cacheTtlSeconds: env.AI_CACHE_TTL,
      prices: env.AI_MODEL_PRICES,
      embedding:
        env.AI_EMBEDDING_PROVIDER === 'none'
          ? null
          : {
              provider: env.AI_EMBEDDING_PROVIDER,
              // Fake vectors are labelled as such: a later switch to a real model never takes them as current.
              model:
                env.AI_EMBEDDING_PROVIDER === 'fake' ? 'fake-embedding' : env.AI_EMBEDDING_MODEL,
              // Required by the env schema when the provider is openai.
              apiKey: env.OPENAI_API_KEY ?? '',
            },
    };
  }

  /** The daily platform AI cost alert (D-144); null when not configured. */
  get aiCostAlert(): { readonly thresholdUsd: number; readonly email: string } | null {
    const { AI_COST_ALERT_THRESHOLD_USD: thresholdUsd, AI_COST_ALERT_EMAIL: email } = this.#env;
    return thresholdUsd !== undefined && email !== undefined ? { thresholdUsd, email } : null;
  }
}

export type AiProviderName = Env['AI_PRIMARY_PROVIDER'];

/** The speech provider of voice note transcription (D-298). */
export interface SpeechConfig {
  readonly provider: 'google' | 'fake';
  readonly model: string;
  /** BCP-47 locale per language a caller may ask for; AUTO sends both. */
  readonly languages: { readonly AR: string; readonly EN: string };
  readonly pricePerMinute: number;
  /** Longer audio is refused (AI-003). */
  readonly maxSeconds: number;
  readonly google?: {
    readonly apiKey: string;
    readonly project: string;
    readonly endpoint: string;
    readonly location: string;
  };
}

export interface AiConfig {
  readonly primary: AiProviderName;
  readonly fallback: AiProviderName;
  readonly openai?: { readonly apiKey: string; readonly model: string };
  readonly gemini?: { readonly apiKey: string; readonly model: string };
  /** The legal-research provider (D-256); `none` = research off. */
  readonly research: Env['AI_RESEARCH_PROVIDER'];
  readonly perplexity?: { readonly apiKey: string; readonly model: string };
  readonly maxOutputTokens: number;
  readonly temperature: number;
  readonly timeoutMs: number;
  readonly cacheTtlSeconds: number;
  readonly prices: Readonly<Record<string, { readonly input: number; readonly output: number }>>;
  /** Embeddings (D-271); null = off. */
  readonly embedding: {
    readonly provider: 'openai' | 'fake';
    readonly model: string;
    readonly apiKey: string;
  } | null;
}
