import type {
  FileEmailAddress,
  IngestedEmail,
  IngestedEmailDetail,
} from '@nexlegtiq/shared-contracts';
import { permissionsFor } from '@nexlegtiq/shared-types';
import type { Role } from '@nexlegtiq/shared-types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse } from 'msw';

import { CASE_FILE } from '../../../test/case-file';
import {
  api,
  http,
  ok,
  renderApp,
  server,
  setupTestServer,
  setViewport,
  signedIn,
} from '../../../test/render-app';

setupTestServer();

const COLD = 20_000;
const SLOW = 60_000;
const FILE_ID = CASE_FILE.id;
const USER_ID = '01920000-0000-7000-8000-0000000000a1';
const EMAIL_ID = '01920000-0000-7000-8000-00000000e001';
const OLD_ID = '01920000-0000-7000-8000-00000000e002';
const HELD_ID = '01920000-0000-7000-8000-00000000e003';
const DOC_ID = '01920000-0000-7000-8000-00000000d001';
const ADDRESS = 'f-abcdefghijklmnopqrstuvwxyz@in.example.test';
const NEW_ADDRESS = 'f-zyxwvutsrqponmlkjihgfedcb@in.example.test';

const EMPTY_PAGE = {
  success: true,
  data: [],
  meta: {
    timestamp: '2026-10-05T10:00:00.000Z',
    requestId: 'req-12345678',
    pagination: { page: 1, limit: 10, total: 0, totalPages: 0, hasMore: false },
  },
};

const email = (id: string, extra: Partial<IngestedEmail> = {}): IngestedEmail => ({
  id,
  status: 'ACCEPTED',
  quarantineReason: null,
  fromAddress: 'sami@office.example.test',
  fromName: 'Sami Nasser',
  subject: 'Court notice for the hearing',
  sentAt: '2026-12-27T08:00:00.000Z',
  receivedAt: '2026-12-27T08:01:00.000Z',
  bodyRemoved: false,
  sender: { id: USER_ID, fullName: 'Sami Nasser' },
  attachments: [
    {
      id: '01920000-0000-7000-8000-00000000a001',
      filename: 'notice.pdf',
      sizeBytes: 20480,
      status: 'IMPORTED',
      skipReason: null,
      documentId: DOC_ID,
    },
  ],
  file: { id: FILE_ID, fileNumber: CASE_FILE.fileNumber, title: CASE_FILE.title },
  ...extra,
});

const detail = (base: IngestedEmail, bodyText: string | null): IngestedEmailDetail => ({
  ...base,
  toAddresses: [ADDRESS],
  ccAddresses: [],
  bodyText,
  senderVerified: true,
  spamFlagged: false,
});

const asRole = (role: Role, uiLanguage: 'AR' | 'EN' = 'EN') =>
  signedIn({ id: USER_ID, role, uiLanguage, permissions: [...permissionsFor(role)] });

interface Calls {
  rotations: number;
  accepted: string[];
  dropped: string[];
}

/** The file with intake on, two emails (one past its 90 days) and one held email for this file. */
function serve(canRotate: boolean, held: IngestedEmail[] = []): Calls {
  const calls: Calls = { rotations: 0, accepted: [], dropped: [] };
  let address: FileEmailAddress = { enabled: true, address: ADDRESS, rotatedAt: null, canRotate };
  const current = email(EMAIL_ID);
  const old = email(OLD_ID, {
    subject: 'Old letter',
    bodyRemoved: true,
    receivedAt: '2026-08-01T08:00:00.000Z',
  });
  server.use(
    http.get(api(`cases/${FILE_ID}`), () => ok(CASE_FILE)),
    http.get(api(`cases/${FILE_ID}/sessions`), () => HttpResponse.json(EMPTY_PAGE)),
    http.get(api(`cases/${FILE_ID}/email-address`), () => ok(address)),
    http.post(api(`cases/${FILE_ID}/email-address/rotate`), () => {
      calls.rotations += 1;
      address = { ...address, address: NEW_ADDRESS, rotatedAt: '2026-12-28T09:00:00.000Z' };
      return ok(address, 201);
    }),
    http.get(api(`cases/${FILE_ID}/emails`), () => ok([current, old])),
    http.get(api(`cases/${FILE_ID}/emails/${EMAIL_ID}`), () =>
      ok(detail(current, 'Dear Sami,\nThe hearing moves to January 12.')),
    ),
    http.get(api(`cases/${FILE_ID}/emails/${OLD_ID}`), () => ok(detail(old, null))),
    http.get(api('ingested-emails/quarantine'), () => ok(held)),
    http.get(api(`ingested-emails/quarantine/${HELD_ID}`), () =>
      ok(detail(held[0] ?? email(HELD_ID), 'Please file this contract.')),
    ),
    http.post(api(`ingested-emails/quarantine/${HELD_ID}/accept`), () => {
      calls.accepted.push(HELD_ID);
      return ok(email(HELD_ID, { status: 'ACCEPTED' }));
    }),
    http.post(api(`ingested-emails/quarantine/${HELD_ID}/drop`), () => {
      calls.dropped.push(HELD_ID);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

const HELD = email(HELD_ID, {
  status: 'QUARANTINED',
  quarantineReason: 'UNKNOWN_SENDER',
  fromAddress: 'layla@client.example.test',
  fromName: 'Layla Haddad',
  subject: 'Signed contract',
  sender: null,
  attachments: [],
});

const openTab = async (locale: 'en' | 'ar' = 'en') => {
  renderApp(`/cases/${FILE_ID}?tab=correspondence`, locale);
  return screen.findByTestId('correspondence', {}, { timeout: COLD });
};

describe('file correspondence tab (MVP-199)', () => {
  it(
    'should show the file address, copy it, and list the emails',
    async () => {
      setViewport(1280);
      asRole('LAWYER');
      serve(false);
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      const tab = within(await openTab());
      expect((await tab.findByTestId('email-address-value')).textContent).toBe(ADDRESS);
      expect(tab.queryByTestId('email-address-rotate')).toBeNull();
      fireEvent.click(tab.getByTestId('email-address-copy'));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(ADDRESS));
      expect(await tab.findByText('Court notice for the hearing')).toBeTruthy();
      expect(tab.getByText('Old letter')).toBeTruthy();
      expect(tab.queryByTestId('email-held-for-file')).toBeNull();
    },
    SLOW,
  );

  it(
    'should read an email as plain text, with its attachment, and say when the body was removed',
    async () => {
      setViewport(1280);
      asRole('LAWYER');
      serve(false);
      const tab = within(await openTab());
      fireEvent.click(await tab.findByTestId(`email-open-${EMAIL_ID}`));
      const drawer = within(await screen.findByTestId('email-view', {}, { timeout: COLD }));
      expect(drawer.getByTestId('email-body').textContent).toContain(
        'The hearing moves to January 12.',
      );
      expect(drawer.getByText('notice.pdf')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      fireEvent.click(tab.getByTestId(`email-open-${OLD_ID}`));
      expect(await screen.findByTestId('email-body-removed', {}, { timeout: COLD })).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should let the office manager replace the address after confirming',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      const calls = serve(true);
      const tab = within(await openTab());
      fireEvent.click(await tab.findByTestId('email-address-rotate'));
      expect(await screen.findByText('Replace this file’s email address?')).toBeTruthy();
      expect(calls.rotations).toBe(0);
      fireEvent.click(screen.getByTestId('confirm-ok'));
      await waitFor(() => expect(calls.rotations).toBe(1));
      await waitFor(() =>
        expect(tab.getByTestId('email-address-value').textContent).toBe(NEW_ADDRESS),
      );
    },
    SLOW,
  );

  it(
    'should point the office manager to held emails for this file',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serve(true, [HELD]);
      const tab = within(await openTab());
      expect(await tab.findByTestId('email-held-for-file', {}, { timeout: COLD })).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should say intake is off when the deployment has it switched off',
    async () => {
      setViewport(1280);
      asRole('LAWYER');
      serve(false);
      server.use(
        http.get(api(`cases/${FILE_ID}/email-address`), () =>
          ok({ enabled: false, address: null, rotatedAt: null, canRotate: false }),
        ),
      );
      const tab = within(await openTab());
      expect(await tab.findByTestId('email-intake-off')).toBeTruthy();
      expect(tab.queryByTestId('email-address-copy')).toBeNull();
    },
    SLOW,
  );

  it(
    'should render in Arabic, right to left',
    async () => {
      setViewport(1280);
      asRole('LAWYER', 'AR');
      serve(false);
      const tab = within(await openTab('ar'));
      expect(await tab.findByText('نسخ العنوان')).toBeTruthy();
      expect(document.documentElement.dir).toBe('rtl');
    },
    SLOW,
  );
});

describe('held emails page (MVP-199)', () => {
  const openPage = async () => {
    renderApp('/settings/email-quarantine');
    return screen.findByTestId('page-email-quarantine', {}, { timeout: COLD });
  };

  it(
    'should accept a held email into its file',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      const calls = serve(true, [HELD]);
      const page = within(await openPage());
      fireEvent.click(await page.findByTestId(`held-open-${HELD_ID}`));
      expect(
        await screen.findByText('Please file this contract.', {}, { timeout: COLD }),
      ).toBeTruthy();
      fireEvent.click(screen.getByTestId('quarantine-accept'));
      await waitFor(() => expect(calls.accepted).toEqual([HELD_ID]));
    },
    SLOW,
  );

  it(
    'should drop a held email only after confirming',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      const calls = serve(true, [HELD]);
      const page = within(await openPage());
      fireEvent.click(await page.findByTestId(`held-open-${HELD_ID}`));
      fireEvent.click(await screen.findByTestId('quarantine-drop', {}, { timeout: COLD }));
      expect(await screen.findByText('Drop this email?')).toBeTruthy();
      expect(calls.dropped).toEqual([]);
      fireEvent.click(screen.getByTestId('confirm-ok'));
      await waitFor(() => expect(calls.dropped).toEqual([HELD_ID]));
    },
    SLOW,
  );

  it(
    'should say when nothing is held',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serve(true, []);
      const page = within(await openPage());
      expect(await page.findByText('No emails are waiting for review.')).toBeTruthy();
    },
    SLOW,
  );
});
