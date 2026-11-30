import type { ClsService } from 'nestjs-cls';

import { PartyRegistry } from './party-registry';
import type { RequestContext } from '../../common/context/request-context';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { AppConfig } from '../../config/app-config';
import { testEnv } from '../../config/env.fixture';
import { parseEnv } from '../../config/env.schema';
import type { PrismaService } from '../../database/prisma.service';
import type { ScopedTransaction } from '../../database/unit-of-work';

const cipher = {
  encrypt: jest.fn((value: string) => `v1:${value}`),
  decrypt: jest.fn((value: string) => value.replace(/^v1:/, '')),
  blindIndex: jest.fn((value: string | undefined) => (value ? `idx-${value}` : null)),
  blindIndexes: jest.fn((value: string | undefined) => (value ? [`idx-${value}`] : [])),
};
const make = (values: Record<string, unknown>) =>
  new PartyRegistry(
    {} as PrismaService,
    { get: (key: string) => values[key] } as unknown as ClsService<RequestContext>,
    cipher as unknown as FieldCipher,
  );

describe('PartyRegistry', () => {
  it('should refuse to work without an office or a caller', () => {
    expect(() => make({}).officeId()).toThrow('No office');
    expect(() => make({}).actorId()).toThrow('No caller');
    expect(make({ userId: 'u1' }).actorId()).toBe('u1');
  });

  it('should open encrypted fields and pass legacy plaintext through', () => {
    const registry = make({ officeId: 'o1' });
    const party = {
      id: 'p1',
      isIndividual: true,
      fullName: 'Layla',
      companyName: null,
      phone: null,
      email: null,
      nationalId: 'v1:123456789',
      taxId: 'plain-tax',
      notes: null,
      address: null,
      legalRepresentative: null,
    };
    const view = registry.present({
      id: 'fp1',
      partyType: 'PLAINTIFF',
      roleLabel: null,
      joinedAt: new Date('2026-11-01T00:00:00Z'),
      party,
    } as never);
    expect(view.party).toMatchObject({ nationalId: '123456789', taxId: 'plain-tax', notes: null });
  });

  it('should seal identifiers on create and audit them as encrypted, omitting absent ones', async () => {
    const registry = make({ officeId: 'o1', userId: 'u1' });
    const tx = {
      party: { create: jest.fn().mockResolvedValue({ id: 'p1' }) },
      auditLog: { create: jest.fn() },
    };
    await registry.create(
      tx as unknown as ScopedTransaction,
      { isIndividual: true, fullName: 'Layla', nationalId: '123', notes: 'n' } as never,
      {} as never,
    );
    const data = tx.party.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ nationalId: 'v1:123', taxId: null, notes: 'v1:n' });
    const audit = JSON.stringify(tx.auditLog.create.mock.calls[0][0].data.newValues);
    expect(audit).toContain('[encrypted]');
    expect(audit).not.toContain('taxId');
    expect(audit).not.toContain('"123"');
  });
});

describe('PartyRegistry.conflictParty during a key rotation (D-270)', () => {
  const OLD = 'a'.repeat(63) + 'b';
  const office = '01920000-0000-7000-8000-0000000000a1';
  const real = (env: Record<string, string>) =>
    new FieldCipher(new AppConfig(parseEnv(testEnv(env))));
  const v1 = real({ ENCRYPTION_KEY: OLD });
  const v2 = real({
    ENCRYPTION_KEY: 'c'.repeat(63) + 'd',
    ENCRYPTION_KEY_VERSION: '2',
    ENCRYPTION_RETIRED_KEYS: `1:${OLD}`,
  });

  it("should match a party's ids under every key, so clients not yet rotated still count as conflicts", () => {
    const registry = new PartyRegistry(
      {} as PrismaService,
      { get: () => office } as unknown as ClsService<RequestContext>,
      v2,
    );
    // A party written after the key change; the office's clients still carry version-1 indexes.
    const party = {
      id: 'p1',
      fullName: 'Omar',
      companyName: null,
      nationalId: v2.encrypt('401234567', CipherContexts.party('nationalId', office, 'p1')),
      taxId: null,
      nationalIdIndex: v2.blindIndex('401234567', `national_id:${office}`),
      taxIdIndex: null,
    } as unknown as Parameters<PartyRegistry['conflictParty']>[0];
    const { nationalIdIndexes, taxIdIndexes } = registry.conflictParty(party);
    expect(nationalIdIndexes).toEqual(
      expect.arrayContaining([
        v2.blindIndex('401234567', `national_id:${office}`),
        v1.blindIndex('401234567', `national_id:${office}`),
      ]),
    );
    expect(taxIdIndexes).toEqual([]);
  });
});
