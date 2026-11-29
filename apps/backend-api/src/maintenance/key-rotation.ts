import { Module } from '@nestjs/common';

import { CoreModule } from '../common/core/core.module';
import { CipherContexts } from '../common/crypto/cipher-contexts';
import { FieldCipher } from '../common/crypto/field-cipher';
import { DatabaseModule } from '../database/database.module';
import { PrismaService } from '../database/prisma.service';

/** Just enough of the app for the rotation command: config, logging, the cipher and the database. */
@Module({ imports: [CoreModule, DatabaseModule] })
export class KeyRotationModule {}

export interface OfficeRotation {
  clients: number;
  parties: number;
  notes: number;
  users: number;
}

export interface RotationCounts extends OfficeRotation {
  offices: number;
  admins: number;
}

type Raw = ReturnType<PrismaService['unscoped']>;
export type RotationTx = Parameters<Parameters<Raw['$transaction']>[0]>[0];

const ENCRYPTED = /^v\d+:/;

/** The helpers every table shares: a value is stale when it is ciphertext without the current key's prefix. */
function sealer(cipher: FieldCipher) {
  const prefix = cipher.currentPrefix;
  const open = (value: string | null, context: string): string | null =>
    value && ENCRYPTED.test(value) ? cipher.decrypt(value, context) : value;
  return {
    prefix,
    // Ciphertext not yet under the current key (Prisma has no NOT inside a field filter).
    stale: <F extends string>(field: F) =>
      ({ AND: [{ [field]: { not: null } }, { NOT: { [field]: { startsWith: prefix } } }] }) as {
        AND: [Record<F, { not: null }>, { NOT: Record<F, { startsWith: string }> }];
      },
    open,
    // Plaintext a column may hold by design (an organisation's older tax id) is left as it is.
    reseal: (value: string | null, context: string): string | null =>
      value && ENCRYPTED.test(value) && !value.startsWith(prefix)
        ? cipher.encrypt(cipher.decrypt(value, context), context)
        : value,
  };
}

/**
 * One office, in the caller's transaction (D-270): its clients, parties, confidential notes and users' MFA secrets move
 * to the current key, and the blind indexes are recomputed from the plaintext. Done as one transaction so the office's
 * clients and parties never sit on two keys at once (the conflict check compares their stored indexes).
 */
export async function rotateOffice(
  tx: RotationTx,
  officeId: string,
  cipher: FieldCipher,
): Promise<OfficeRotation> {
  const { prefix, stale, open, reseal } = sealer(cipher);

  const clients = await tx.client.findMany({
    where: { officeId, OR: [stale('nationalId'), stale('taxId')] },
    select: { id: true, nationalId: true, taxId: true },
  });
  for (const client of clients) {
    const context = (field: 'nationalId' | 'taxId') =>
      CipherContexts.client(field, officeId, client.id);
    await tx.client.updateMany({
      where: { id: client.id, officeId },
      data: {
        nationalId: reseal(client.nationalId, context('nationalId')),
        taxId: reseal(client.taxId, context('taxId')),
        nationalIdIndex: cipher.blindIndex(
          open(client.nationalId, context('nationalId')),
          `national_id:${officeId}`,
        ),
        taxIdIndex: cipher.blindIndex(open(client.taxId, context('taxId')), `tax_id:${officeId}`),
      },
    });
  }

  const parties = await tx.party.findMany({
    where: {
      officeId,
      OR: [stale('nationalId'), stale('taxId'), stale('notes')],
    },
    select: { id: true, nationalId: true, taxId: true, notes: true },
  });
  for (const party of parties) {
    const context = (field: 'nationalId' | 'taxId' | 'notes') =>
      CipherContexts.party(field, officeId, party.id);
    await tx.party.updateMany({
      where: { id: party.id, officeId },
      data: {
        nationalId: reseal(party.nationalId, context('nationalId')),
        taxId: reseal(party.taxId, context('taxId')),
        notes: reseal(party.notes, context('notes')),
        nationalIdIndex: cipher.blindIndex(
          open(party.nationalId, context('nationalId')),
          `national_id:${officeId}`,
        ),
        taxIdIndex: cipher.blindIndex(open(party.taxId, context('taxId')), `tax_id:${officeId}`),
      },
    });
  }

  const notes = await tx.fileNote.findMany({
    where: { officeId, isConfidential: true, NOT: { body: { startsWith: prefix } } },
    select: { id: true, body: true },
  });
  for (const note of notes) {
    const body = reseal(note.body, CipherContexts.note(officeId, note.id));
    if (body !== null) {
      await tx.fileNote.updateMany({ where: { id: note.id, officeId }, data: { body } });
    }
  }

  const users = await tx.user.findMany({
    where: { officeId, ...stale('mfaSecret') },
    select: { id: true, mfaSecret: true },
  });
  for (const user of users) {
    await tx.user.updateMany({
      where: { id: user.id, officeId },
      data: { mfaSecret: reseal(user.mfaSecret, CipherContexts.userMfaSecret(user.id)) },
    });
  }

  return {
    clients: clients.length,
    parties: parties.length,
    notes: notes.length,
    users: users.length,
  };
}

/**
 * The rotation command (D-270): every office, then the platform admins' MFA secrets, then one platform audit row with
 * the counts. Resumable and idempotent: only rows without the current `v<n>:` prefix are touched, so a run after an
 * interruption continues where it stopped and a run with nothing left changes nothing.
 */
export async function rotateEncryption(
  prisma: PrismaService,
  cipher: FieldCipher,
): Promise<RotationCounts> {
  // unscoped: platform maintenance across every office, run by the operator (D-270); each query names its office.
  const raw = prisma.unscoped();
  const { stale, reseal } = sealer(cipher);
  const counts: RotationCounts = {
    offices: 0,
    clients: 0,
    parties: 0,
    notes: 0,
    users: 0,
    admins: 0,
  };

  const offices = await raw.office.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  for (const { id: officeId } of offices) {
    const done = await raw.$transaction((tx: RotationTx) => rotateOffice(tx, officeId, cipher));
    counts.clients += done.clients;
    counts.parties += done.parties;
    counts.notes += done.notes;
    counts.users += done.users;
    if (done.clients + done.parties + done.notes + done.users > 0) counts.offices += 1;
  }

  const admins = await raw.platformAdmin.findMany({
    where: stale('mfaSecret'),
    select: { id: true, mfaSecret: true },
  });
  for (const admin of admins) {
    await raw.platformAdmin.update({
      where: { id: admin.id },
      data: { mfaSecret: reseal(admin.mfaSecret, CipherContexts.adminMfaSecret(admin.id)) },
    });
  }
  counts.admins = admins.length;

  await raw.platformAuditLog.create({
    data: {
      adminId: null,
      action: 'ENCRYPTION_KEY_ROTATED',
      entityType: 'FieldCipher',
      newValues: { keyVersion: cipher.currentPrefix.slice(1, -1), ...counts },
    },
  });
  return counts;
}
