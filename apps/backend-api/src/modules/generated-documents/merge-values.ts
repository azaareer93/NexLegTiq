import { Injectable } from '@nestjs/common';
import { MERGE_FIELDS } from '@nexlegtiq/shared-contracts';
import { permissionsFor } from '@nexlegtiq/shared-types';
import { formatDate } from '@nexlegtiq/shared-utils';
import { ClsService } from 'nestjs-cls';

import type { RequestContext } from '../../common/context/request-context';
import { CipherContexts } from '../../common/crypto/cipher-contexts';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';

const PARTY_SELECT = {
  id: true,
  fullName: true,
  companyName: true,
  nationalId: true,
  taxId: true,
  address: true,
  phone: true,
  email: true,
  legalRepresentative: true,
} as const satisfies Prisma.PartySelect;

const FILE_SELECT = {
  fileNumber: true,
  title: true,
  courtCaseNumber: true,
  openingDate: true,
  court: { select: { nameAr: true, nameEn: true } },
  judge: { select: { fullName: true } },
  clients: {
    where: { isPrimary: true, client: { deletedAt: null } },
    take: 1,
    select: {
      client: {
        select: {
          id: true,
          displayName: true,
          fullName: true,
          companyName: true,
          nationalId: true,
          taxId: true,
          phone: true,
          email: true,
          address: true,
        },
      },
    },
  },
  parties: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { partyType: true, party: { select: PARTY_SELECT } },
  },
} as const satisfies Prisma.LegalFileSelect;

type Put = (path: string, value: string | null | undefined) => void;
type FileRow = Prisma.LegalFileGetPayload<{ select: typeof FILE_SELECT }>;
type ClientRow = FileRow['clients'][number]['client'];
type PartyRow = Prisma.PartyGetPayload<{ select: typeof PARTY_SELECT }>;

function putFile(put: Put, file: FileRow, language: 'AR' | 'EN'): void {
  put('file.fileNumber', file.fileNumber);
  put('file.title', file.title);
  put('file.courtCaseNumber', file.courtCaseNumber);
  const court =
    file.court &&
    (language === 'EN' ? (file.court.nameEn ?? file.court.nameAr) : file.court.nameAr);
  put('file.courtName', court);
  put('file.judgeName', file.judge?.fullName);
  // A calendar date (`@db.Date`): shown as stored, in no zone.
  const openingDate = file.openingDate.toISOString().slice(0, 10);
  put('file.openingDate', formatDate(openingDate, { locale: language === 'AR' ? 'ar' : 'en' }));
}

export interface MergeSource {
  readonly fileId: string;
  /** Who generates: the `user.*` fields, and whether client identity numbers may be filled. */
  readonly userId: string;
  readonly language: 'AR' | 'EN';
}

/**
 * The values of the merge-field catalogue (D-272) for one file, by path (D-283): only fields with a value are present,
 * so a missing path is a missing value. A client's national and tax ids are read only for someone who may manage
 * clients (the client record is theirs to see); parties' ids are already shown to anyone who reads the file. Run in the
 * request (preview, generation) and again in the worker, in the file's office.
 */
@Injectable()
export class MergeValues {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async load({ fileId, userId, language }: MergeSource): Promise<Map<string, string>> {
    const db = this.prisma.db;
    const [office, file, user] = await Promise.all([
      db.office.findFirstOrThrow({
        select: { ...fieldsOf(MERGE_FIELDS.office), timezone: true },
      }),
      db.legalFile.findFirst({ where: { id: fileId, deletedAt: null }, select: FILE_SELECT }),
      db.user.findFirst({
        where: { id: userId },
        select: { fullName: true, email: true, phone: true, role: true },
      }),
    ]);
    if (!file) throw new ResourceNotFoundException();
    const values = new Map<string, string>();
    const put: Put = (path, value) => {
      const text = value?.trim();
      if (text) values.set(path, text);
    };
    const locale = language === 'AR' ? 'ar' : 'en';
    for (const field of MERGE_FIELDS.office) put(`office.${field}`, office[field]);
    putFile(put, file, language);
    const client = file.clients[0]?.client;
    if (client)
      this.putClient(
        put,
        client,
        user !== null && permissionsFor(user.role).includes('manage:clients'),
      );
    this.putParties(put, file.parties);
    for (const field of MERGE_FIELDS.user) put(`user.${field}`, user?.[field]);
    put('today', formatDate(new Date(), { locale, timeZone: office.timezone }));
    return values;
  }

  private putClient(put: Put, client: ClientRow, withIds: boolean): void {
    for (const field of [
      'displayName',
      'fullName',
      'companyName',
      'phone',
      'email',
      'address',
    ] as const) {
      put(`client.${field}`, client[field]);
    }
    if (!withIds) return;
    const officeId = this.officeId();
    for (const field of ['nationalId', 'taxId'] as const) {
      put(
        `client.${field}`,
        this.open(client[field], CipherContexts.client(field, officeId, client.id)),
      );
    }
  }

  /** The file's first party with each role (D-272). */
  private putParties(put: Put, parties: FileRow['parties']): void {
    const roles = new Set<string>();
    for (const { partyType, party } of parties) {
      if (roles.has(partyType)) continue;
      roles.add(partyType);
      this.putParty(put, `parties[${partyType}]`, party);
    }
  }

  private putParty(put: Put, prefix: string, party: PartyRow): void {
    const officeId = this.officeId();
    put(`${prefix}.name`, party.fullName ?? party.companyName);
    put(
      `${prefix}.nationalId`,
      this.open(party.nationalId, CipherContexts.party('nationalId', officeId, party.id)),
    );
    put(
      `${prefix}.taxId`,
      this.open(party.taxId, CipherContexts.party('taxId', officeId, party.id)),
    );
    for (const field of ['address', 'phone', 'email', 'legalRepresentative'] as const) {
      put(`${prefix}.${field}`, party[field]);
    }
  }

  /** An encrypted column (D-056); a company's tax id is stored as written. */
  private open(value: string | null, context: string): string | null {
    if (!value) return null;
    return /^v\d+:/.test(value) ? this.cipher.decrypt(value, context) : value;
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of merge values');
    return officeId;
  }
}

function fieldsOf<const T extends readonly string[]>(names: T): { [K in T[number]]: true } {
  return Object.fromEntries(names.map((name) => [name, true])) as { [K in T[number]]: true };
}
