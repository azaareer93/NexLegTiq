import { randomBytes } from 'node:crypto';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** 16 random bytes in lower-case base32 without padding: 26 characters, 128 bits (D-300). */
export const EMAIL_TOKEN = /^[a-z2-7]{26}$/;
const LOCAL_PART = /^f-([a-z2-7]{26})$/;

function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** A new, unguessable file address token. Lower case only: mail systems may change the case of a local part. */
export function newEmailToken(): string {
  return base32(randomBytes(16));
}

/** `f-<token>@<domain>`: the address shown on the file. */
export function fileEmailAddress(token: string, domain: string): string {
  return `f-${token}@${domain}`;
}

/**
 * The token of an address on the intake domain (`F-…@IN.EXAMPLE.COM` too), or null for any other address. A display
 * name or angle brackets around it are tolerated; sub-addresses (`f-token+x@…`) are not file addresses.
 */
export function tokenOfAddress(address: string, domain: string): string | null {
  const bare = (/<([^<>]*)>\s*$/.exec(address)?.[1] ?? address).trim().toLowerCase();
  const at = bare.lastIndexOf('@');
  if (at < 0 || bare.slice(at + 1) !== domain.toLowerCase()) return null;
  return LOCAL_PART.exec(bare.slice(0, at))?.[1] ?? null;
}
