import { z } from 'zod';

const required = z.string().trim().min(1);

/** Voice note transcription (D-298), part of the backend env contract (`env.schema.ts`). */
export const SPEECH_ENV = {
  // Voice note transcription (D-298): `google` = Cloud Speech-to-Text v2 in the EU; `none` = off (AI-001 when asked).
  SPEECH_PROVIDER: z.enum(['none', 'google', 'fake']).default('none'),
  // An API key that may call Speech-to-Text v2 in the project below; never put in the URL.
  GOOGLE_SPEECH_CREDENTIALS: required.optional(),
  GOOGLE_SPEECH_PROJECT: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/)
    .optional(),
  // The EU multi-region endpoint and location (D-021): audio is processed in the EU and not kept by Google.
  GOOGLE_SPEECH_ENDPOINT: z.url().default('https://eu-speech.googleapis.com'),
  GOOGLE_SPEECH_LOCATION: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/)
    .default('eu'),
  GOOGLE_SPEECH_MODEL: z.string().trim().min(1).default('chirp_3'),
  // BCP-47 locales sent for an Arabic or English note; AUTO sends both and keeps the one the provider detects.
  GOOGLE_SPEECH_LANGUAGE_AR: z.string().trim().min(2).default('ar-PS'),
  GOOGLE_SPEECH_LANGUAGE_EN: z.string().trim().min(2).default('en-US'),
  // USD per audio minute, for the cost on AiUsage.
  GOOGLE_SPEECH_PRICE_PER_MINUTE: z.coerce.number().min(0).default(0.016),
  // A longer note is refused (AI-003): its chunks must fit the `ai` queue's attempt (330 s).
  TRANSCRIPTION_MAX_SECONDS: z.coerce.number().int().min(60).max(7200).default(1800),
};

const SpeechObject = z.object(SPEECH_ENV);
type SpeechEnv = z.output<typeof SpeechObject>;

/** Production checks for the speech variables, merged into `PRODUCTION_RULES` in `env.schema.ts`. */
export const SPEECH_PRODUCTION_RULES: readonly (readonly [
  keyof SpeechEnv,
  (env: SpeechEnv) => boolean,
  string,
])[] = [
  [
    'SPEECH_PROVIDER',
    (env) => env.SPEECH_PROVIDER === 'fake',
    'must not use the fake speech provider in production',
  ],
  [
    'GOOGLE_SPEECH_ENDPOINT',
    // The key and unredacted audio go there (D-298): only Google's own hosts.
    (env) =>
      !env.GOOGLE_SPEECH_ENDPOINT.startsWith('https:') ||
      !new URL(env.GOOGLE_SPEECH_ENDPOINT).hostname.endsWith('.googleapis.com'),
    'must be an https://*.googleapis.com endpoint in production',
  ],
];

/** `SPEECH_PROVIDER=google` needs the key and the project. */
export const speechCredentialsPresent = (env: SpeechEnv): boolean =>
  env.SPEECH_PROVIDER !== 'google' ||
  (env.GOOGLE_SPEECH_CREDENTIALS !== undefined && env.GOOGLE_SPEECH_PROJECT !== undefined);

export const SPEECH_CREDENTIALS_ISSUE = {
  message:
    'GOOGLE_SPEECH_CREDENTIALS and GOOGLE_SPEECH_PROJECT are required for SPEECH_PROVIDER=google',
  path: ['GOOGLE_SPEECH_CREDENTIALS'],
};
