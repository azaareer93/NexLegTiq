import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { toWesternDigits } from '@nexlegtiq/shared-utils';

import { AppConfig } from '../../config/app-config';

const IV_BYTES = 12;
const TAG_BYTES = 16;

interface FieldKey {
  readonly version: number;
  readonly key: Buffer;
  /** A separate key for blind indexes, derived from the field key, so an index never reveals anything about ciphertexts. */
  readonly indexKey: Buffer;
}

function fieldKey(version: number, hex: string): FieldKey {
  const key = Buffer.from(hex, 'hex');
  return {
    version,
    key,
    // The info string is the same for every version: version 1 indexes stay as they were.
    indexKey: Buffer.from(hkdfSync('sha256', key, '', 'nexlegtiq blind index v1', 32)),
  };
}

/**
 * App-level encryption of never-searched sensitive fields (D-056, ops-security.md): AES-256-GCM, a fresh 96-bit IV per
 * value, stored as `v<n>:<base64url(iv | tag | ciphertext)>` where `n` is the key version (the database CHECKs require
 * the prefix). `context` is bound as additional data (e.g. `clients.national_id:<officeId>:<id>`), so a value copied to
 * another column or office fails to decrypt instead of being read there.
 * Rotation (D-270): new values use the current key; a value is read with the key its prefix names, current or retired,
 * until the rotation command (`rotate-encryption`) has re-encrypted it.
 */
@Injectable()
export class FieldCipher {
  readonly #current: FieldKey;
  readonly #byVersion: ReadonlyMap<number, FieldKey>;

  constructor(config: AppConfig) {
    const { current, retired } = config.encryptionKeys;
    this.#current = fieldKey(current.version, current.key);
    this.#byVersion = new Map(
      [this.#current, ...retired.map(({ version, key }) => fieldKey(version, key))].map(
        (key) => [key.version, key] as const,
      ),
    );
  }

  /** The prefix new values get: rows without it still need the rotation command. */
  get currentPrefix(): string {
    return `v${this.#current.version}:`;
  }

  /**
   * Blind index of an identifier (D-135) under the current key: HMAC-SHA256 of the value with digits made Western and
   * everything but letters and digits dropped, upper-cased — so `٤٠١ 234-567` and `401234567` match. `scope` (e.g.
   * `national_id:<officeId>`) keeps indexes of different kinds and offices apart. Exact match only; null for an empty
   * value. Stored with every write.
   */
  blindIndex(value: string | null | undefined, scope: string): string | null {
    return this.index(this.#current, value, scope);
  }

  /**
   * The value's index under every key, current first: what a lookup must match while a rotation is under way (a row not
   * yet re-indexed still carries an index from a retired key). Empty for an empty value.
   */
  blindIndexes(value: string | null | undefined, scope: string): string[] {
    const indexes = [...this.#byVersion.values()].map((key) => this.index(key, value, scope));
    return [...new Set(indexes.filter((index): index is string => index !== null))];
  }

  encrypt(plain: string, context: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#current.key, iv);
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return `${this.currentPrefix}${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`;
  }

  /** Throws (→ 500 SYS-001) on an unknown version, a wrong context or tampered data; never returns garbage. */
  decrypt(stored: string, context: string): string {
    const [version, payload, ...rest] = stored.split(':');
    const key = /^v\d+$/.test(version ?? '')
      ? this.#byVersion.get(Number(version?.slice(1)))
      : undefined;
    if (!key || payload === undefined || rest.length > 0) {
      throw new Error('Unsupported ciphertext format');
    }
    const bytes = Buffer.from(payload, 'base64url');
    if (bytes.length < IV_BYTES + TAG_BYTES) throw new Error('Unsupported ciphertext format');
    const decipher = createDecipheriv('aes-256-gcm', key.key, bytes.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
  }

  private index(key: FieldKey, value: string | null | undefined, scope: string): string | null {
    const normalized = toWesternDigits(value ?? '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .toUpperCase();
    if (!normalized) return null;
    return createHmac('sha256', key.indexKey).update(`${scope}:${normalized}`).digest('hex');
  }
}
