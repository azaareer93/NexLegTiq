import { rotateEncryption } from './key-rotation';
import { CipherContexts } from '../common/crypto/cipher-contexts';
import { FieldCipher } from '../common/crypto/field-cipher';
import { AppConfig } from '../config/app-config';
import { testEnv } from '../config/env.fixture';
import { parseEnv } from '../config/env.schema';
import type { PrismaService } from '../database/prisma.service';

const OLD = 'a'.repeat(63) + 'b';
const NEW = 'c'.repeat(63) + 'd';
const OFFICE = '01920000-0000-7000-8000-0000000000a1';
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

/** The rows the rotation reads (already filtered to the stale ones, as the database would) and what it writes. */
function database() {
  const client = {
    id: 'c1',
    nationalId: v1.encrypt('401234567', CipherContexts.client('nationalId', OFFICE, 'c1')),
    taxId: null,
  };
  const party = {
    id: 'p1',
    nationalId: null,
    // An organisation's older tax id may be plaintext by design: it stays as it is.
    taxId: '562001234',
    notes: v1.encrypt('Opposing counsel', CipherContexts.party('notes', OFFICE, 'p1')),
  };
  const note = { id: 'n1', body: v1.encrypt('Secret', CipherContexts.note(OFFICE, 'n1')) };
  const message = {
    id: 'm1',
    threadId: 't1',
    body: v1.encrypt('مرحبا', CipherContexts.portalMessage(OFFICE, 't1', 'm1')),
  };
  const user = { id: 'u1', mfaSecret: v1.encrypt('JBSWY3DP', CipherContexts.userMfaSecret('u1')) };
  const admin = {
    id: 'a1',
    mfaSecret: v1.encrypt('KRSXG5CT', CipherContexts.adminMfaSecret('a1')),
  };
  const writes: Record<string, { data: Record<string, unknown> }[]> = {};
  const record = (table: string) =>
    jest.fn(async (args: { data: Record<string, unknown> }) => {
      (writes[table] ??= []).push(args);
      return { count: 1 };
    });
  const tx = {
    client: { findMany: jest.fn(async () => [client]), updateMany: record('client') },
    party: { findMany: jest.fn(async () => [party]), updateMany: record('party') },
    fileNote: { findMany: jest.fn(async () => [note]), updateMany: record('fileNote') },
    portalMessage: {
      findMany: jest.fn(async () => [message]),
      updateMany: record('portalMessage'),
    },
    user: { findMany: jest.fn(async () => [user]), updateMany: record('user') },
  };
  const raw = {
    office: { findMany: jest.fn(async () => [{ id: OFFICE }]) },
    $transaction: jest.fn(async (work: (t: typeof tx) => Promise<unknown>) => work(tx)),
    platformAdmin: { findMany: jest.fn(async () => [admin]), updateMany: record('platformAdmin') },
    platformAuditLog: { create: record('audit') },
  };
  const prisma = { unscoped: () => raw } as unknown as PrismaService;
  return { prisma, writes, tx };
}

describe('rotateEncryption (D-270)', () => {
  it('should re-encrypt every stale value under the current key and recompute the indexes from the plaintext', async () => {
    const { prisma, writes } = database();
    await expect(rotateEncryption(prisma, v2)).resolves.toEqual({
      offices: 1,
      clients: 1,
      parties: 1,
      notes: 1,
      messages: 1,
      users: 1,
      admins: 1,
    });

    const written = (table: string) => {
      const row = writes[table]?.[0];
      if (!row) throw new Error(`nothing written to ${table}`);
      return row.data as Record<string, string | null>;
    };
    const client = written('client');
    expect(client['nationalId']).toMatch(/^v2:/);
    expect(
      v2.decrypt(String(client['nationalId']), CipherContexts.client('nationalId', OFFICE, 'c1')),
    ).toBe('401234567');
    expect(client['nationalIdIndex']).toBe(v2.blindIndex('401234567', `national_id:${OFFICE}`));
    expect(client['taxIdIndex']).toBeNull();

    // An organisation's older plaintext tax id ends encrypted too, so a second run finds nothing left.
    const party = written('party');
    expect(v2.decrypt(String(party['taxId']), CipherContexts.party('taxId', OFFICE, 'p1'))).toBe(
      '562001234',
    );
    expect(party['taxIdIndex']).toBe(v2.blindIndex('562001234', `tax_id:${OFFICE}`));
    // Only written when the row still holds what was read (compare-and-swap).
    expect(writes['party']?.[0]).toMatchObject({ where: { id: 'p1', taxId: '562001234' } });
    expect(v2.decrypt(String(party['notes']), CipherContexts.party('notes', OFFICE, 'p1'))).toBe(
      'Opposing counsel',
    );

    expect(v2.decrypt(String(written('fileNote')['body']), CipherContexts.note(OFFICE, 'n1'))).toBe(
      'Secret',
    );
    expect(
      v2.decrypt(
        String(written('portalMessage')['body']),
        CipherContexts.portalMessage(OFFICE, 't1', 'm1'),
      ),
    ).toBe('مرحبا');
    expect(written('user')['mfaSecret']).toMatch(/^v2:/);
    expect(
      v2.decrypt(
        String(written('platformAdmin')['mfaSecret']),
        CipherContexts.adminMfaSecret('a1'),
      ),
    ).toBe('KRSXG5CT');
    expect(written('audit')).toMatchObject({
      adminId: null,
      action: 'ENCRYPTION_KEY_ROTATED',
      newValues: { keyVersion: '2', clients: 1 },
    });
  });

  it('should leave a row changed since it was read for the next run, and not count it', async () => {
    const { prisma, tx } = database();
    tx.client.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(rotateEncryption(prisma, v2)).resolves.toMatchObject({ clients: 0, parties: 1 });
  });

  it('should only ask for rows not yet on the current key, and count an office with nothing to do as untouched', async () => {
    const { prisma, tx } = database();
    tx.client.findMany.mockResolvedValue([]);
    tx.party.findMany.mockResolvedValue([]);
    tx.fileNote.findMany.mockResolvedValue([]);
    tx.portalMessage.findMany.mockResolvedValue([]);
    tx.user.findMany.mockResolvedValue([]);
    await expect(rotateEncryption(prisma, v2)).resolves.toMatchObject({ offices: 0, clients: 0 });
    expect(tx.client.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          officeId: OFFICE,
          OR: [
            {
              AND: [{ nationalId: { not: null } }, { NOT: { nationalId: { startsWith: 'v2:' } } }],
            },
            { AND: [{ taxId: { not: null } }, { NOT: { taxId: { startsWith: 'v2:' } } }] },
          ],
        },
      }),
    );
  });
});
