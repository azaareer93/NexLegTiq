import { randomUUID } from 'node:crypto';

import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { KeyRotationModule, rotateOffice } from './key-rotation';
import { CipherContexts } from '../common/crypto/cipher-contexts';
import { FieldCipher } from '../common/crypto/field-cipher';
import { AppConfig } from '../config/app-config';
import { integrationEnv, REQUIRED_TEST_ENV } from '../config/env.fixture';
import { parseEnv } from '../config/env.schema';
import { PrismaService } from '../database/prisma.service';
import { liveSubscription } from '../modules/subscriptions/subscription.test-helper';

// The integration suites write with the fixture key as version 1; the rotation moves one fresh office to version 2.
const OLD = REQUIRED_TEST_ENV.ENCRYPTION_KEY;
const NEW = 'c'.repeat(63) + 'd';

/**
 * One office on real PostgreSQL (D-270): the CHECKs accept the new prefix, the stale-row filters find what they must,
 * and the application reads the rotated rows. Office-scoped only: rotating the whole shared test database would move
 * other suites' rows to a key they do not have.
 */
describe('key rotation (PostgreSQL)', () => {
  let app: INestApplicationContext;
  let raw: ReturnType<PrismaService['unscoped']>;
  let officeId = '';
  const v1 = new FieldCipher(new AppConfig(parseEnv(integrationEnv())));
  const v2 = new FieldCipher(
    new AppConfig(
      parseEnv(
        integrationEnv({
          ENCRYPTION_KEY: NEW,
          ENCRYPTION_KEY_VERSION: '2',
          ENCRYPTION_RETIRED_KEYS: `1:${OLD}`,
        }),
      ),
    ),
  );

  beforeAll(async () => {
    Object.assign(process.env, integrationEnv());
    const module = await Test.createTestingModule({ imports: [KeyRotationModule] }).compile();
    app = await module.init();
    raw = app.get(PrismaService).unscoped();
    officeId = (
      await raw.office.create({
        data: {
          name: 'Rotation office',
          settings: { create: {} },
          subscriptions: liveSubscription(),
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw && officeId) {
      const where = { officeId };
      await raw.fileNote.deleteMany({ where });
      await raw.party.deleteMany({ where });
      await raw.client.deleteMany({ where });
      await raw.user.deleteMany({ where });
      await raw.subscription.deleteMany({ where });
      await raw.officeSettings.deleteMany({ where });
      await raw.office.deleteMany({ where: { id: officeId } });
    }
    await app?.close();
  });

  it("should move an office's encrypted fields and indexes to the new key, then find nothing left", async () => {
    const clientId = randomUUID();
    const partyId = randomUUID();
    await raw.client.create({
      data: {
        id: clientId,
        officeId,
        clientType: 'INDIVIDUAL',
        displayName: 'أحمد',
        fullName: 'أحمد',
        nationalId: v1.encrypt(
          '401234567',
          CipherContexts.client('nationalId', officeId, clientId),
        ),
        nationalIdIndex: v1.blindIndex('401234567', `national_id:${officeId}`),
      },
    });
    await raw.party.create({
      data: {
        id: partyId,
        officeId,
        isIndividual: true,
        fullName: 'خالد',
        notes: v1.encrypt('سري', CipherContexts.party('notes', officeId, partyId)),
      },
    });
    // An organisation whose tax id predates encryption: plaintext, the only identifier it has.
    const companyId = randomUUID();
    await raw.party.create({
      data: {
        id: companyId,
        officeId,
        isIndividual: false,
        companyName: 'شركة',
        taxId: '562001234',
        taxIdIndex: v1.blindIndex('562001234', `tax_id:${officeId}`),
      },
    });
    const authorId = randomUUID();
    await raw.user.create({
      data: {
        id: authorId,
        officeId,
        fullName: 'Rotation',
        email: `rotation-${randomUUID()}@example.test`,
        passwordHash: '!',
        role: 'OFFICE_MANAGER',
        mfaSecret: v1.encrypt('JBSWY3DP', CipherContexts.userMfaSecret(authorId)),
      },
    });
    const noteId = randomUUID();
    await raw.fileNote.create({
      data: {
        id: noteId,
        officeId,
        clientId,
        authorId,
        isConfidential: true,
        body: v1.encrypt('ملاحظة سرية', CipherContexts.note(officeId, noteId)),
      },
    });
    // A note that is not confidential is plaintext by design and stays untouched.
    await raw.fileNote.create({ data: { officeId, clientId, authorId, body: 'عادية' } });

    const first = await raw.$transaction((tx) => rotateOffice(tx, officeId, v2));
    expect(first).toEqual({ clients: 1, parties: 2, notes: 1, messages: 0, users: 1 });

    const company = await raw.party.findUniqueOrThrow({ where: { id: companyId } });
    expect(
      v2.decrypt(company.taxId ?? '', CipherContexts.party('taxId', officeId, companyId)),
    ).toBe('562001234');
    expect(company.taxIdIndex).toBe(v2.blindIndex('562001234', `tax_id:${officeId}`));
    const note = await raw.fileNote.findUniqueOrThrow({ where: { id: noteId } });
    expect(v2.decrypt(note.body, CipherContexts.note(officeId, noteId))).toBe('ملاحظة سرية');
    expect(await raw.fileNote.count({ where: { officeId, body: 'عادية' } })).toBe(1);
    const user = await raw.user.findUniqueOrThrow({ where: { id: authorId } });
    expect(v2.decrypt(user.mfaSecret ?? '', CipherContexts.userMfaSecret(authorId))).toBe(
      'JBSWY3DP',
    );

    const client = await raw.client.findUniqueOrThrow({ where: { id: clientId } });
    expect(client.nationalId).toMatch(/^v2:/);
    expect(
      v2.decrypt(client.nationalId ?? '', CipherContexts.client('nationalId', officeId, clientId)),
    ).toBe('401234567');
    expect(client.nationalIdIndex).toBe(v2.blindIndex('401234567', `national_id:${officeId}`));
    const party = await raw.party.findUniqueOrThrow({ where: { id: partyId } });
    expect(v2.decrypt(party.notes ?? '', CipherContexts.party('notes', officeId, partyId))).toBe(
      'سري',
    );

    await expect(raw.$transaction((tx) => rotateOffice(tx, officeId, v2))).resolves.toEqual({
      clients: 0,
      parties: 0,
      notes: 0,
      messages: 0,
      users: 0,
    });
  });
});
