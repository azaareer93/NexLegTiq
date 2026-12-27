import { z } from 'zod';

const HEX_KEY = /^[0-9a-fA-F]{64}$/;

/** The field cipher's keys (D-056, D-270), part of the backend env contract (`env.schema.ts`). */
export const ENCRYPTION_ENV = {
  // AES-256-GCM key of the field cipher (D-056, ops-security.md): 32 random bytes as 64 hex characters.
  ENCRYPTION_KEY: z
    .string()
    .regex(HEX_KEY, 'must be 32 bytes written as 64 hexadecimal characters'),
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
};

/** A retired key is an older version and another key: otherwise a value could be read with the wrong one (D-270). */
export function retiredKeysValid(env: {
  readonly ENCRYPTION_KEY: string;
  readonly ENCRYPTION_KEY_VERSION: number;
  readonly ENCRYPTION_RETIRED_KEYS: readonly { readonly version: number; readonly key: string }[];
}): boolean {
  const retired = env.ENCRYPTION_RETIRED_KEYS;
  return (
    retired.every(
      ({ version, key }) =>
        version < env.ENCRYPTION_KEY_VERSION &&
        key.toLowerCase() !== env.ENCRYPTION_KEY.toLowerCase(),
    ) && new Set(retired.map(({ version }) => version)).size === retired.length
  );
}
