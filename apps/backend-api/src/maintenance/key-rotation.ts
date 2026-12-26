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
  /** Portal messages (D-280). */
  messages: number;
  users: number;
}

export interface RotationCounts extends OfficeRotation {
  /** Offices where at least one row was rewritten. */
  offices: number;
  admins: number;
}

type Raw = ReturnType<PrismaService['unscoped']>;
export type RotationTx = Parameters<Parameters<Raw['$transaction']>[0]>[0];

// An office's rotation is one transaction; Prisma's 5 s default would roll a large office back on every run.
// shortcut: one transaction per office reads all its stale rows at once; page by id when an office passes ~100k rows.
const OFFICE_TX_TIMEOUT_MS = 10 * 60_000;
const ENCRYPTED = /^v\d+:/;

/** The helpers every table shares. */
function sealer(cipher: FieldCipher) {
  const prefix = cipher.currentPrefix;
  const open = (value: string | null, context: string): string | null =>
    value && ENCRYPTED.test(value) ? cipher.decrypt(value, context) : value;
  return {
    prefix,
    /** Not null and not under the current key: older ciphertext, or a plaintext id from before encryption. */
    stale: <F extends string>(field: F) =>
      ({ AND: [{ [field]: { not: null } }, { NOT: { [field]: { startsWith: prefix } } }] }) as {
        AND: [Record<F, { not: null }>, { NOT: Record<F, { startsWith: string }> }];
      },
    open,
    // Everything ends under the current key: older ciphertext and an organisation's older plaintext tax id alike
    // (writes have always encrypted since), so a finished run leaves nothing for the next one.
    reseal: (value: string | null, context: string): string | null =>
      value && !value.startsWith(prefix)
        ? cipher.encrypt(open(value, context) ?? '', context)
        : value,
  };
}

/**
 * One office, in the caller's transaction (D-270): its clients, parties, confidential notes and users' MFA secrets move
 * to the current key, and the blind indexes are recomputed from the plaintext. Every write is conditional on the values
 * read (compare-and-swap): a row a user changed meanwhile is left for the next run instead of being overwritten.
 */
export async function rotateOffice(
  tx: RotationTx,
  officeId: string,
  cipher: FieldCipher,
): Promise<OfficeRotation> {
  const { prefix, stale, open, reseal } = sealer(cipher);
  const done: OfficeRotation = { clients: 0, parties: 0, notes: 0, messages: 0, users: 0 };

  const clients = await tx.client.findMany({
    where: { officeId, OR: [stale('nationalId'), stale('taxId')] },
    select: { id: true, nationalId: true, taxId: true },
  });
  for (const client of clients) {
    const context = (field: 'nationalId' | 'taxId') =>
      CipherContexts.client(field, officeId, client.id);
    const { count } = await tx.client.updateMany({
      where: { id: client.id, officeId, nationalId: client.nationalId, taxId: client.taxId },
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
    done.clients += count;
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
    const { count } = await tx.party.updateMany({
      where: {
        id: party.id,
        officeId,
        nationalId: party.nationalId,
        taxId: party.taxId,
        notes: party.notes,
      },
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
    done.parties += count;
  }

  const notes = await tx.fileNote.findMany({
    where: { officeId, isConfidential: true, NOT: { body: { startsWith: prefix } } },
    select: { id: true, body: true },
  });
  for (const note of notes) {
    const body = reseal(note.body, CipherContexts.note(officeId, note.id));
    if (body === null) continue;
    const { count } = await tx.fileNote.updateMany({
      where: { id: note.id, officeId, body: note.body },
      data: { body },
    });
    done.notes += count;
  }

  const messages = await tx.portalMessage.findMany({
    where: { officeId, NOT: { body: { startsWith: prefix } } },
    select: { id: true, threadId: true, body: true },
  });
  for (const message of messages) {
    const body = reseal(
      message.body,
      CipherContexts.portalMessage(officeId, message.threadId, message.id),
    );
    if (body === null) continue;
    const { count } = await tx.portalMessage.updateMany({
      where: { id: message.id, officeId, body: message.body },
      data: { body },
    });
    done.messages += count;
  }

  const users = await tx.user.findMany({
    where: { officeId, ...stale('mfaSecret') },
    select: { id: true, mfaSecret: true },
  });
  for (const user of users) {
    const { count } = await tx.user.updateMany({
      where: { id: user.id, officeId, mfaSecret: user.mfaSecret },
      data: { mfaSecret: reseal(user.mfaSecret, CipherContexts.userMfaSecret(user.id)) },
    });
    done.users += count;
  }
  return done;
}

/**
 * The rotation command (D-270): every office, then the platform admins' MFA secrets, then one platform audit row with
 * the counts. Resumable and idempotent: only rows without the current `v<n>:` prefix are touched, so a run after an
 * interruption continues where it stopped and a run with nothing left reports all counts 0.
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
    messages: 0,
    users: 0,
    admins: 0,
  };

  const offices = await raw.office.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  for (const { id: officeId } of offices) {
    const done = await raw.$transaction((tx: RotationTx) => rotateOffice(tx, officeId, cipher), {
      timeout: OFFICE_TX_TIMEOUT_MS,
    });
    counts.clients += done.clients;
    counts.parties += done.parties;
    counts.notes += done.notes;
    counts.messages += done.messages;
    counts.users += done.users;
    if (done.clients + done.parties + done.notes + done.messages + done.users > 0)
      counts.offices += 1;
  }

  const admins = await raw.platformAdmin.findMany({
    where: stale('mfaSecret'),
    select: { id: true, mfaSecret: true },
  });
  for (const admin of admins) {
    // Conditional too: a secret reset meanwhile (after a suspected leak) must never be put back.
    const { count } = await raw.platformAdmin.updateMany({
      where: { id: admin.id, mfaSecret: admin.mfaSecret },
      data: { mfaSecret: reseal(admin.mfaSecret, CipherContexts.adminMfaSecret(admin.id)) },
    });
    counts.admins += count;
  }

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
