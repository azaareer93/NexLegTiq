import { Injectable } from '@nestjs/common';
import type { FileParty, NewPartyRequest, Party, PartyQuery } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import type { ConflictParty } from './conflict-detection';
import { auditRow } from '../../common/audit/audit.service';
import type { ClientInfo } from '../../common/context/client-info';
import type { RequestContext } from '../../common/context/request-context';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { PrismaService } from '../../database/prisma.service';
import type { ScopedTransaction } from '../../database/unit-of-work';
import { Prisma } from '../../generated/prisma/client';

type EncryptedField = 'nationalId' | 'taxId' | 'notes';

export const PARTY_SELECT = {
  id: true,
  isIndividual: true,
  fullName: true,
  companyName: true,
  phone: true,
  email: true,
  nationalId: true,
  taxId: true,
  address: true,
  legalRepresentative: true,
  notes: true,
  nationalIdIndex: true,
  taxIdIndex: true,
} as const;
export const FILE_PARTY_SELECT = {
  id: true,
  partyType: true,
  roleLabel: true,
  joinedAt: true,
  party: { select: PARTY_SELECT },
} as const;
export type PartyRow = Prisma.PartyGetPayload<{ select: typeof PARTY_SELECT }>;
type FilePartyRow = Prisma.FilePartyGetPayload<{ select: typeof FILE_PARTY_SELECT }>;

/** `%`, `_` and `\` are literal in a search term. */
const likePattern = (term: string) => `%${term.replace(/[\\%_]/g, '\\$&')}%`;
export const nameOf = (party: { fullName: string | null; companyName: string | null }) =>
  party.fullName ?? party.companyName ?? '';

/**
 * The office's party registry (D-030, D-135): search, creation with encrypted identifiers and notes (D-056) plus their
 * blind indexes, and the decrypted view of a file party. Also the audit rows of the parties services.
 */
@Injectable()
export class PartyRegistry {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
    private readonly cipher: FieldCipher,
  ) {}

  /** Reuse picker: Arabic-normalised name substring, or an exact national/tax id; by name. */
  async search(query: PartyQuery): Promise<Party[]> {
    const officeId = this.officeId();
    const term = query.search.trim();
    const conditions = [Prisma.sql`p.office_id = ${officeId}::uuid`];
    if (term) {
      const matches = [
        Prisma.sql`nlq_normalize_ar(coalesce(p.full_name, p.company_name)) LIKE nlq_normalize_ar(${likePattern(term)})`,
      ];
      // Every key's index: during a key rotation a row may still carry one from a retired key (D-270).
      const nationalIdIndexes = this.cipher.blindIndexes(term, `national_id:${officeId}`);
      const taxIdIndexes = this.cipher.blindIndexes(term, `tax_id:${officeId}`);
      if (nationalIdIndexes.length > 0)
        matches.push(Prisma.sql`p.national_id_index IN (${Prisma.join(nationalIdIndexes)})`);
      if (taxIdIndexes.length > 0)
        matches.push(Prisma.sql`p.tax_id_index IN (${Prisma.join(taxIdIndexes)})`);
      conditions.push(Prisma.sql`(${Prisma.join(matches, ' OR ')})`);
    }
    const page = await this.prisma.db.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM parties p WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY coalesce(p.full_name, p.company_name) ASC, p.id ASC
      LIMIT ${query.limit}`;
    const rows = await this.prisma.db.party.findMany({
      where: { id: { in: page.map((row) => row.id) } },
      select: PARTY_SELECT,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return page.flatMap(({ id }) => {
      const row = byId.get(id);
      return row ? [toParty(row)] : [];
    });
  }

  async create(
    tx: ScopedTransaction,
    input: NewPartyRequest,
    client: ClientInfo,
  ): Promise<PartyRow> {
    const officeId = this.officeId();
    // The id is made here because the ciphertexts are bound to it (D-108).
    const id = uuidV7();
    const party = await tx.party.create({
      data: {
        id,
        officeId,
        isIndividual: input.isIndividual,
        fullName: input.fullName ?? null,
        companyName: input.companyName ?? null,
        nationalId: this.seal('nationalId', id, input.nationalId),
        taxId: this.seal('taxId', id, input.taxId),
        notes: this.seal('notes', id, input.notes),
        nationalIdIndex: this.cipher.blindIndex(input.nationalId, `national_id:${officeId}`),
        taxIdIndex: this.cipher.blindIndex(input.taxId, `tax_id:${officeId}`),
        address: input.address ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        legalRepresentative: input.legalRepresentative ?? null,
      },
      select: PARTY_SELECT,
    });
    const { nationalId, taxId, notes, ...plain } = input;
    await tx.auditLog.create({
      data: this.audit(client, 'Party', id, 'CREATE', null, {
        ...plain,
        ...(nationalId && { nationalId: '[encrypted]' }),
        ...(taxId && { taxId: '[encrypted]' }),
        ...(notes && { notes: '[encrypted]' }),
      }),
    });
    return party;
  }

  present(row: FilePartyRow): FileParty {
    const { party } = row;
    return {
      id: row.id,
      partyType: row.partyType,
      roleLabel: row.roleLabel,
      joinedAt: row.joinedAt.toISOString(),
      party: {
        ...toParty(party),
        nationalId: this.open('nationalId', party.id, party.nationalId),
        taxId: this.open('taxId', party.id, party.taxId),
        address: party.address,
        legalRepresentative: party.legalRepresentative,
        notes: this.open('notes', party.id, party.notes),
      },
    };
  }

  audit(
    client: ClientInfo,
    entityType: 'Party' | 'FileParty' | 'ConflictOfInterest',
    entityId: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE',
    oldValues: object | null,
    newValues: object | null,
  ) {
    return auditRow(
      {
        officeId: this.officeId(),
        userId: this.actorId(),
        entityType,
        entityId,
        action,
        oldValues,
        newValues,
      },
      client,
    );
  }

  actorId(): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new Error('No caller in the request context');
    return userId;
  }

  officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }

  /**
   * What the conflict check needs to know about a party. The identifiers' indexes under every key, from the plaintext
   * (D-270): between a key change and the end of the rotation, the clients it is compared with may carry either.
   */
  conflictParty(party: PartyRow): ConflictParty {
    const officeId = this.officeId();
    const indexes = (field: 'nationalId' | 'taxId', scope: string, stored: string | null) => [
      ...new Set([
        ...this.cipher.blindIndexes(
          this.open(field, party.id, party[field]),
          `${scope}:${officeId}`,
        ),
        ...(stored ? [stored] : []),
      ]),
    ];
    return {
      id: party.id,
      name: nameOf(party),
      nationalIdIndexes: indexes('nationalId', 'national_id', party.nationalIdIndex),
      taxIdIndexes: indexes('taxId', 'tax_id', party.taxIdIndex),
    };
  }

  /** Additional data of a party's encrypted field: column, office and row (D-108). */
  private context(field: EncryptedField, partyId: string): string {
    return CipherContexts.party(field, this.officeId(), partyId);
  }

  private seal(field: EncryptedField, partyId: string, value: string | undefined): string | null {
    return value ? this.cipher.encrypt(value, this.context(field, partyId)) : null;
  }

  /** An organisation's tax id written before this story may be plaintext (only individuals' had to be encrypted). */
  private open(field: EncryptedField, partyId: string, value: string | null): string | null {
    if (!value) return null;
    return /^v[0-9]+:/.test(value)
      ? this.cipher.decrypt(value, this.context(field, partyId))
      : value;
  }
}

function toParty(
  row: Pick<PartyRow, 'id' | 'isIndividual' | 'fullName' | 'companyName' | 'phone' | 'email'>,
): Party {
  return {
    id: row.id,
    isIndividual: row.isIndividual,
    name: nameOf(row),
    fullName: row.fullName,
    companyName: row.companyName,
    phone: row.phone,
    email: row.email,
  };
}
