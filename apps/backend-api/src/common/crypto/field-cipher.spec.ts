import { FieldCipher } from './field-cipher';
import { AppConfig } from '../../config/app-config';
import { testEnv } from '../../config/env.fixture';
import { parseEnv } from '../../config/env.schema';

const cipherWith = (key?: string) =>
  new FieldCipher(new AppConfig(parseEnv(testEnv(key ? { ENCRYPTION_KEY: key } : {}))));

describe('FieldCipher', () => {
  const cipher = cipherWith();
  const context = 'clients.national_id:office-a';

  it('should round-trip Arabic and Latin text with a v1 prefix the database CHECK accepts', () => {
    for (const plain of ['401234567', 'رقم ٤٠١٢٣٤٥٦٧', '']) {
      const stored = cipher.encrypt(plain, context);
      expect(stored).toMatch(/^v[0-9]+:/);
      expect(stored).not.toContain(plain || '\u0000');
      expect(cipher.decrypt(stored, context)).toBe(plain);
    }
  });

  it('should use a fresh IV, so equal values do not look equal', () => {
    expect(cipher.encrypt('401234567', context)).not.toBe(cipher.encrypt('401234567', context));
  });

  it('should refuse another context, another key, tampered data and unknown formats', () => {
    const stored = cipher.encrypt('401234567', context);
    expect(() => cipher.decrypt(stored, 'clients.national_id:office-b')).toThrow();
    expect(() => cipherWith('f'.repeat(63) + 'e').decrypt(stored, context)).toThrow();
    const payload = Buffer.from(stored.slice(3), 'base64url');
    payload[payload.length - 1] = (payload[payload.length - 1] ?? 0) ^ 1;
    expect(() => cipher.decrypt(`v1:${payload.toString('base64url')}`, context)).toThrow();
    for (const bad of ['v2:abc', '401234567', 'v1:', 'v1:a:b']) {
      expect(() => cipher.decrypt(bad, context)).toThrow('Unsupported ciphertext format');
    }
  });

  it('should give equal blind indexes for the same identifier however it is typed, and nothing else (D-135)', () => {
    const scope = 'national_id:office-a';
    const index = cipher.blindIndex('401234567', scope);
    expect(index).toMatch(/^[0-9a-f]{64}$/);
    expect(cipher.blindIndex('٤٠١ 234-567', scope)).toBe(index);
    expect(cipher.blindIndex('ab-12', scope)).toBe(cipher.blindIndex('AB12', scope));
    expect(cipher.blindIndex('401234567', 'national_id:office-b')).not.toBe(index);
    expect(cipher.blindIndex('401234568', scope)).not.toBe(index);
    expect(cipherWith('f'.repeat(63) + 'e').blindIndex('401234567', scope)).not.toBe(index);
    expect(cipher.blindIndex(' - ', scope)).toBeNull();
    expect(cipher.blindIndex(null, scope)).toBeNull();
  });
});

describe('FieldCipher key rotation (D-270)', () => {
  const OLD = 'a'.repeat(63) + 'b';
  const NEW = 'c'.repeat(63) + 'd';
  const context = 'clients.national_id:office-a:client-1';
  const scope = 'national_id:office-a';
  const v1 = new FieldCipher(new AppConfig(parseEnv(testEnv({ ENCRYPTION_KEY: OLD }))));
  const v2 = new FieldCipher(
    new AppConfig(
      parseEnv(
        testEnv({
          ENCRYPTION_KEY: NEW,
          ENCRYPTION_KEY_VERSION: '2',
          ENCRYPTION_RETIRED_KEYS: `1:${OLD}`,
        }),
      ),
    ),
  );

  it('should write with the current version and still read values of a retired key', () => {
    const old = v1.encrypt('401234567', context);
    expect(old).toMatch(/^v1:/);
    expect(v2.currentPrefix).toBe('v2:');
    expect(v2.encrypt('401234567', context)).toMatch(/^v2:/);
    expect(v2.decrypt(old, context)).toBe('401234567');
  });

  it('should refuse a version it has no key for', () => {
    const newer = v2.encrypt('401234567', context);
    expect(() => v1.decrypt(newer, context)).toThrow('Unsupported ciphertext format');
    expect(() => v2.decrypt(`v9:${newer.slice(3)}`, context)).toThrow(
      'Unsupported ciphertext format',
    );
    expect(() => v2.decrypt(`x2:${newer.slice(3)}`, context)).toThrow(
      'Unsupported ciphertext format',
    );
  });

  it("should keep version 1's blind indexes and give a lookup every key's index, current first", () => {
    const before = v1.blindIndex('401234567', scope);
    expect(v2.blindIndex('401234567', scope)).not.toBe(before);
    expect(v2.blindIndexes('401234567', scope)).toEqual([
      v2.blindIndex('401234567', scope),
      before,
    ]);
    expect(v2.blindIndexes(' ', scope)).toEqual([]);
  });

  it('should refuse retired keys that are not older, repeat a version, or equal the current key', () => {
    const env = (retired: string, version = '2') =>
      testEnv({
        ENCRYPTION_KEY: NEW,
        ENCRYPTION_KEY_VERSION: version,
        ENCRYPTION_RETIRED_KEYS: retired,
      });
    expect(() => parseEnv(env(`2:${OLD}`))).toThrow('ENCRYPTION_RETIRED_KEYS');
    expect(() => parseEnv(env(`1:${OLD},1:${'e'.repeat(64)}`, '3'))).toThrow(
      'ENCRYPTION_RETIRED_KEYS',
    );
    expect(() => parseEnv(env(`1:${NEW}`))).toThrow('ENCRYPTION_RETIRED_KEYS');
    expect(() => parseEnv(env('1:short'))).toThrow('ENCRYPTION_RETIRED_KEYS');
  });
});
