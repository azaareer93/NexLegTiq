import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { correspondenceApi, emailQuarantineApi } from './ingested-emails.js';

const ORIGIN = 'http://api.test';
const FILE = '01920000-0000-7000-8000-0000000001f1';
const EMAIL = '01920000-0000-7000-8000-0000000009e1';
const meta = { timestamp: '2026-12-28T10:00:00.000Z', requestId: 'req-12345678' };
const ok = (data: unknown) => HttpResponse.json({ success: true, data, meta });
const SUMMARY = {
  id: EMAIL,
  status: 'QUARANTINED',
  quarantineReason: 'UNKNOWN_SENDER',
  fromAddress: 'counsel@law.example',
  fromName: 'Counsel',
  subject: 'Offer',
  sentAt: null,
  receivedAt: '2026-12-28T09:00:00.000Z',
  bodyRemoved: false,
  sender: null,
  attachments: [],
  file: { id: FILE, fileNumber: '2026-LIT-00001', title: 'Lease' },
};
const DETAIL = {
  ...SUMMARY,
  toAddresses: [],
  ccAddresses: [],
  bodyText: 'Hi',
  senderVerified: false,
  spamFlagged: false,
};

const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createApiClient({
  baseURL: ORIGIN,
  realm: 'office',
  getToken: () => 'access-1',
  setToken: () => undefined,
  onAuthFailure: () => undefined,
});

describe('correspondenceApi / emailQuarantineApi (D-300)', () => {
  it("should read a file's address and correspondence", async () => {
    const address = {
      enabled: true,
      address: `f-${'a'.repeat(26)}@in.example.com`,
      rotatedAt: null,
      canRotate: false,
    };
    server.use(
      http.get(`${ORIGIN}/api/v1/cases/${FILE}/email-address`, () => ok(address)),
      http.post(`${ORIGIN}/api/v1/cases/${FILE}/email-address/rotate`, () =>
        ok({ ...address, canRotate: true }),
      ),
      http.get(`${ORIGIN}/api/v1/cases/${FILE}/emails`, () =>
        ok([{ ...SUMMARY, status: 'ACCEPTED', file: null }]),
      ),
      http.get(`${ORIGIN}/api/v1/cases/${FILE}/emails/${EMAIL}`, () => ok(DETAIL)),
    );
    const api = correspondenceApi(client, FILE);
    await expect(api.address()).resolves.toEqual(address);
    await expect(api.rotateAddress()).resolves.toMatchObject({ canRotate: true });
    await expect(api.list()).resolves.toHaveLength(1);
    await expect(api.get(EMAIL)).resolves.toMatchObject({ bodyText: 'Hi' });
  });

  it('should list, accept and drop held emails', async () => {
    const calls: string[] = [];
    server.use(
      http.get(`${ORIGIN}/api/v1/ingested-emails/quarantine`, () => ok([SUMMARY])),
      http.post(`${ORIGIN}/api/v1/ingested-emails/quarantine/${EMAIL}/accept`, () => {
        calls.push('accept');
        return ok({ ...DETAIL, status: 'ACCEPTED', quarantineReason: null });
      }),
      http.post(`${ORIGIN}/api/v1/ingested-emails/quarantine/${EMAIL}/drop`, () => {
        calls.push('drop');
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const api = emailQuarantineApi(client);
    await expect(api.list()).resolves.toEqual([SUMMARY]);
    await expect(api.accept(EMAIL)).resolves.toMatchObject({ status: 'ACCEPTED' });
    await expect(api.drop(EMAIL)).resolves.toBeUndefined();
    expect(calls).toEqual(['accept', 'drop']);
  });
});
