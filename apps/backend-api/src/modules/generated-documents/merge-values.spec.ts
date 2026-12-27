import { MergeValues } from './merge-values';
import { ResourceNotFoundException } from '../../common/errors/app.exception';

const OFFICE = '01920000-0000-7000-8000-0000000000aa';
const office = {
  name: 'مكتب النور',
  registrationNumber: null,
  taxId: '562',
  phone: ' ',
  email: 'office@example.test',
  address: 'Ramallah',
  website: null,
  timezone: 'Asia/Hebron',
};
const party = (id: string, fullName: string | null, extra: object = {}) => ({
  id,
  fullName,
  companyName: 'Company',
  nationalId: null,
  taxId: null,
  address: null,
  phone: null,
  email: null,
  legalRepresentative: null,
  ...extra,
});
const file = {
  fileNumber: '2026/0042',
  title: 'Lease',
  courtCaseNumber: null,
  openingDate: new Date('2026-03-05T00:00:00Z'),
  court: { nameAr: 'محكمة رام الله', nameEn: 'Ramallah Court' },
  judge: { fullName: 'Judge Salem' },
  clients: [
    {
      client: {
        id: 'c1',
        displayName: 'Omar',
        fullName: 'Omar Haddad',
        companyName: null,
        nationalId: 'v1:sealed-national',
        taxId: 'plain-tax',
        phone: '0599',
        email: null,
        address: 'Nablus\nOld City',
      },
    },
  ],
  parties: [
    { partyType: 'PLAINTIFF', party: party('p1', 'First', { nationalId: 'v1:sealed-party' }) },
    { partyType: 'PLAINTIFF', party: party('p2', 'Second') },
    { partyType: 'DEFENDANT', party: party('p3', null, { legalRepresentative: 'Rep' }) },
  ],
};

function build({ role = 'LAWYER', found = true, user = true } = {}) {
  const db = {
    office: { findFirstOrThrow: jest.fn().mockResolvedValue(office) },
    legalFile: { findFirst: jest.fn().mockResolvedValue(found ? file : null) },
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          user ? { fullName: 'Layla', email: 'layla@example.test', phone: null, role } : null,
        ),
    },
  };
  const cipher = { decrypt: jest.fn((value: string) => `plain(${value})`) };
  const cls = { get: jest.fn(() => OFFICE) };
  return { merge: new MergeValues({ db } as never, cipher as never, cls as never), db, cipher };
}

describe('MergeValues', () => {
  it('should read the catalogue for one file, only the fields that have a value', async () => {
    const { merge, cipher, db } = build();
    const values = await merge.load({ fileId: 'f1', userId: 'u1', language: 'AR' });
    expect(Object.fromEntries(values)).toEqual({
      'office.name': 'مكتب النور',
      'office.taxId': '562',
      'office.email': 'office@example.test',
      'office.address': 'Ramallah',
      'file.fileNumber': '2026/0042',
      'file.title': 'Lease',
      'file.courtName': 'محكمة رام الله',
      'file.judgeName': 'Judge Salem',
      'file.openingDate': '05/03/2026',
      'client.displayName': 'Omar',
      'client.fullName': 'Omar Haddad',
      'client.phone': '0599',
      'client.address': 'Nablus\nOld City',
      // A lawyer manages clients: the identity numbers are filled (a plain value stays as written).
      'client.nationalId': 'plain(v1:sealed-national)',
      'client.taxId': 'plain-tax',
      // The first plaintiff only; a party without a person's name uses its company name.
      'parties[PLAINTIFF].name': 'First',
      'parties[PLAINTIFF].nationalId': 'plain(v1:sealed-party)',
      'parties[DEFENDANT].name': 'Company',
      'parties[DEFENDANT].legalRepresentative': 'Rep',
      'user.fullName': 'Layla',
      'user.email': 'layla@example.test',
      today: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/) as unknown,
    });
    expect(cipher.decrypt).toHaveBeenCalledWith(
      'v1:sealed-national',
      `clients.national_id:${OFFICE}:c1`,
    );
    expect(cipher.decrypt).toHaveBeenCalledWith(
      'v1:sealed-party',
      `parties.national_id:${OFFICE}:p1`,
    );
    expect(db.legalFile.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 'f1', deletedAt: null },
    });
  });

  it("should leave a client's identity numbers out for someone who may not manage clients", async () => {
    for (const options of [{ role: 'TRAINEE' }, { user: false }]) {
      const values = await build(options).merge.load({
        fileId: 'f1',
        userId: 'u1',
        language: 'EN',
      });
      expect(values.has('client.nationalId')).toBe(false);
      expect(values.has('client.taxId')).toBe(false);
      expect(values.get('client.fullName')).toBe('Omar Haddad');
    }
  });

  it('should name the court in English for an English template, in Arabic when it has no English name', async () => {
    const { merge, db } = build();
    expect(
      (await merge.load({ fileId: 'f1', userId: 'u1', language: 'EN' })).get('file.courtName'),
    ).toBe('Ramallah Court');
    db.legalFile.findFirst.mockResolvedValueOnce({
      ...file,
      court: { nameAr: 'محكمة', nameEn: null },
      judge: null,
      clients: [],
      parties: [],
    });
    const values = await merge.load({ fileId: 'f1', userId: 'u1', language: 'EN' });
    expect(values.get('file.courtName')).toBe('محكمة');
    expect(values.has('file.judgeName')).toBe(false);
    expect(values.has('client.fullName')).toBe(false);
  });

  it('should answer 404 for a file that is gone, and refuse to run without an office', async () => {
    await expect(
      build({ found: false }).merge.load({ fileId: 'f1', userId: 'u1', language: 'AR' }),
    ).rejects.toBeInstanceOf(ResourceNotFoundException);
    const { merge } = build();
    (merge as unknown as { cls: { get: () => undefined } }).cls.get = () => undefined;
    await expect(merge.load({ fileId: 'f1', userId: 'u1', language: 'AR' })).rejects.toThrow(
      'No office in the context of merge values',
    );
  });
});
