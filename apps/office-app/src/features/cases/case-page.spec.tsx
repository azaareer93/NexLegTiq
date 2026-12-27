import type { Case } from '@nexlegtiq/shared-contracts';
import { permissionsFor } from '@nexlegtiq/shared-types';
import type { Role } from '@nexlegtiq/shared-types';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { HttpResponse } from 'msw';

import { changesOf } from './components/EditCaseDrawer';
import { fileActions, readTab, visibleTabs } from './file-page';
import type { FileActions } from './file-page';
import {
  api,
  fail,
  http,
  ok,
  renderApp,
  server,
  setupTestServer,
  setViewport,
  signedIn,
  USER,
} from '../../test/render-app';

setupTestServer();

const SLOW = 60_000;
const AXE_SLOW = 180_000;
const COLD = 20_000;

const ID = '01920000-0000-7000-8000-0000000001f1';
const LAWYER_ID = '01920000-0000-7000-8000-0000000000a1';
const PARALEGAL_ID = '01920000-0000-7000-8000-0000000000a2';

const FILE: Case = {
  id: ID,
  fileNumber: '2026-LIT-00007',
  title: 'Land dispute',
  fileType: 'LITIGATION',
  fileTypeName: { nameAr: 'تقاضٍ', nameEn: 'Litigation' },
  status: 'OPEN',
  priority: 'HIGH',
  openingDate: '2026-10-01',
  isConfidential: false,
  primaryClient: { id: '01920000-0000-7000-8000-0000000000c1', displayName: 'Omar Khalil' },
  responsibleLawyer: { id: LAWYER_ID, fullName: 'Sami Nasser' },
  updatedAt: '2026-10-05T09:00:00.000Z',
  description: 'Boundary of the olive grove',
  subType: null,
  legacySubType: null,
  closingDate: null,
  responsibleParalegal: { id: PARALEGAL_ID, fullName: 'Rana Odeh' },
  courtCaseNumber: '123/2026',
  court: {
    id: '01920000-0000-7000-8000-0000000000d1',
    nameAr: 'محكمة بداية رام الله',
    nameEn: 'Ramallah Court of First Instance',
    courtType: 'FIRST_INSTANCE',
  },
  judge: { id: '01920000-0000-7000-8000-0000000000e1', fullName: 'Judge Hani' },
  jurisdiction: 'PALESTINE',
  billingMethod: 'HOURLY',
  hourlyRate: '150.00',
  fixedFee: null,
  retainerBalance: '500.00',
  currency: 'ILS',
  clients: [
    {
      id: '01920000-0000-7000-8000-0000000000c1',
      displayName: 'Omar Khalil',
      clientType: 'INDIVIDUAL',
      isPrimary: true,
    },
  ],
  team: [
    { id: LAWYER_ID, fullName: 'Sami Nasser', role: 'RESPONSIBLE_LAWYER' },
    { id: PARALEGAL_ID, fullName: 'Rana Odeh', role: 'PARALEGAL' },
  ],
  counts: { parties: 2, notes: 3 },
  createdAt: '2026-10-01T09:00:00.000Z',
};

const userAs = (role: Role, id = USER.id) => ({ id, role, permissions: permissionsFor(role) });
const asRole = (role: Role, id = USER.id, uiLanguage: 'AR' | 'EN' = 'EN') =>
  signedIn({ id, role, uiLanguage, permissions: [...permissionsFor(role)] });

const EMPTY_PAGE = {
  success: true,
  data: [],
  meta: {
    timestamp: '2026-10-05T10:00:00.000Z',
    requestId: 'req-12345678',
    pagination: { page: 1, limit: 10, total: 0, totalPages: 0, hasMore: false },
  },
};

function serveFile(file: Case = FILE) {
  server.use(
    http.get(api(`cases/${ID}`), () => ok(file)),
    // The next-hearing card reads the file's upcoming hearings.
    http.get(api(`cases/${ID}/sessions`), () => HttpResponse.json(EMPTY_PAGE)),
  );
}
const page = () => screen.findByTestId('page-case', {}, { timeout: COLD });

describe('file page rules', () => {
  const none: FileActions = {
    edit: false,
    reassign: false,
    close: false,
    reopen: false,
    archive: false,
    delete: false,
    confidentiality: false,
    billing: false,
  };

  it('should offer each role only its actions', () => {
    expect(fileActions(FILE, userAs('OFFICE_MANAGER'))).toEqual({
      edit: true,
      reassign: true,
      close: true,
      reopen: false,
      // Only a closed file can be archived.
      archive: false,
      delete: true,
      confidentiality: true,
      billing: true,
    });
    // A lawyer: edits assigned files only; close/reopen only as the responsible lawyer (D-052).
    expect(fileActions(FILE, userAs('LAWYER', LAWYER_ID))).toMatchObject({
      edit: true,
      close: true,
      confidentiality: true,
      delete: false,
    });
    expect(fileActions(FILE, userAs('LAWYER'))).toMatchObject({ edit: false, close: false });
    // The paralegal on the team edits, but cannot touch confidentiality or billing (D-096).
    expect(fileActions(FILE, userAs('PARALEGAL', PARALEGAL_ID))).toMatchObject({
      edit: true,
      confidentiality: false,
      billing: false,
    });
    expect(fileActions(FILE, userAs('TRAINEE'))).toEqual(none);
    expect(fileActions({ ...FILE, status: 'ARCHIVED' }, userAs('OFFICE_MANAGER'))).toEqual(none);
  });

  it('should read the tab from the URL and fall back to Details', () => {
    const lawyer = visibleTabs((p) => permissionsFor('LAWYER').includes(p));
    expect(lawyer).not.toContain('audit');
    expect(readTab(new URLSearchParams('tab=parties'), lawyer)).toBe('parties');
    expect(readTab(new URLSearchParams('tab=audit'), lawyer)).toBe('details');
    expect(readTab(new URLSearchParams('tab=pizza'), lawyer)).toBe('details');
    expect(readTab(new URLSearchParams(), lawyer)).toBe('details');
  });

  it('should send only the changed fields the user may edit, clearing emptied ones', () => {
    const manager = fileActions(FILE, userAs('OFFICE_MANAGER'));
    const values = {
      title: ' Land dispute (appeal) ',
      description: '',
      subTypeId: '',
      courtCaseNumber: '123/2026',
      priority: 'HIGH',
      billingMethod: 'HOURLY',
      hourlyRate: '200',
      fixedFee: '',
      isConfidential: true,
    };
    expect(changesOf(FILE, values, manager)).toEqual({
      title: 'Land dispute (appeal)',
      description: null,
      hourlyRate: '200',
      isConfidential: true,
    });
    const paralegal = fileActions(FILE, userAs('PARALEGAL', PARALEGAL_ID));
    expect(changesOf(FILE, values, paralegal)).toEqual({
      title: 'Land dispute (appeal)',
      description: null,
    });
    // A picked sub-type is sent; clearing the select (undefined) removes the file's one (D-261).
    const sub = { id: '01920000-0000-7000-8000-0000000005b1', nameAr: 'عمالي', nameEn: 'Labour' };
    expect(changesOf(FILE, { subTypeId: sub.id }, manager)).toEqual({ subTypeId: sub.id });
    expect(changesOf({ ...FILE, subType: sub }, { subTypeId: undefined }, manager)).toEqual({
      subTypeId: null,
    });
  });
});

describe('file page', () => {
  it(
    'should show the header and the Details cards',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile();
      renderApp(`/cases/${ID}`);
      await page();
      const heading = screen.getByTestId('case-heading');
      expect(within(heading).getByText('2026-LIT-00007').closest('[dir="ltr"]')).toBeTruthy();
      expect(within(heading).getByText('Land dispute')).toBeTruthy();
      expect(screen.getAllByText('Open').length).toBeGreaterThan(0);
      expect(screen.getAllByText('Sami Nasser').length).toBeGreaterThan(0);
      expect(
        within(screen.getByTestId('case-card-court')).getByText('Ramallah Court of First Instance'),
      ).toBeTruthy();
      expect(within(screen.getByTestId('case-card-billing')).getByText('₪150.00')).toBeTruthy();
      expect(
        within(screen.getByTestId('case-card-clients')).getByText('Primary client'),
      ).toBeTruthy();
      expect(screen.getByTestId('case-card-next-hearing')).toBeTruthy();
      expect(screen.getByTestId('case-edit')).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should keep the tab in the URL',
    async () => {
      setViewport(1280);
      asRole('LAWYER', LAWYER_ID);
      serveFile();
      const { router } = renderApp(`/cases/${ID}?tab=audit`);
      await page();
      // A lawyer cannot open Audit: the link falls back to Details, and the tab is not offered.
      expect(screen.getByTestId('case-details')).toBeTruthy();
      expect(screen.queryByTestId('tab-audit')).toBeNull();
      // The AI tab loads its summaries, documents and quota: answer them as empty.
      server.use(
        http.get(api(`cases/${ID}/similar`), () => ok([])),
        http.get(api('ai/summaries'), () => ok([])),
        http.get(api('ai/usage'), () =>
          ok({ used: 0, quota: null, remaining: null, resetsAt: '2026-12-01T00:00:00.000Z' }),
        ),
        http.get(api(`cases/${ID}/documents`), () =>
          HttpResponse.json({
            success: true,
            data: [],
            meta: {
              timestamp: '2026-11-10T00:00:00.000Z',
              requestId: 'req-12345678',
              pagination: { page: 1, limit: 100, total: 0, totalPages: 0, hasMore: false },
            },
          }),
        ),
      );
      fireEvent.click(screen.getByTestId('tab-ai'));
      await waitFor(() => expect(router.state.location.search).toBe('?tab=ai'));
      expect(await screen.findByTestId('ai-tab')).toBeTruthy();
      expect(screen.getByTestId('similar-cases')).toBeTruthy();
      fireEvent.click(screen.getByTestId('tab-details'));
      await waitFor(() => expect(router.state.location.search).toBe(''));
      // Tab switches replace the history entry, so "back" leaves the file.
      expect(router.state.historyAction).toBe('REPLACE');
    },
    SLOW,
  );

  it(
    'should offer a responsible lawyer the lifecycle actions but not reassign or delete',
    async () => {
      setViewport(1280);
      asRole('LAWYER', LAWYER_ID);
      serveFile();
      renderApp(`/cases/${ID}`);
      await page();
      fireEvent.click(screen.getByTestId('case-actions'));
      expect(await screen.findByTestId('case-action-close')).toBeTruthy();
      // An open file is not archived, and only OM/SL archive (D-153).
      expect(screen.queryByTestId('case-action-archive')).toBeNull();
      expect(screen.getByTestId('case-action-edit')).toBeTruthy();
      expect(screen.queryByTestId('case-action-reassign')).toBeNull();
      expect(screen.queryByTestId('case-action-delete')).toBeNull();
      // Open tasks: the first close is refused with their count, the second is forced with a reason.
      const bodies: unknown[] = [];
      server.use(
        http.post(api(`cases/${ID}/close`), async ({ request }) => {
          const body = (await request.json()) as { force: boolean };
          bodies.push(body);
          return body.force
            ? new HttpResponse(null, { status: 204 })
            : HttpResponse.json(
                {
                  success: false,
                  error: {
                    code: 'BIZ-003',
                    message: 'open tasks',
                    details: [
                      {
                        field: 'force',
                        message: 'validation.openTasks',
                        params: { openTasks: '2' },
                      },
                    ],
                  },
                  meta: { timestamp: '2026-11-09T10:00:00.000Z', requestId: 'req-12345678' },
                },
                { status: 422 },
              );
        }),
      );
      fireEvent.click(screen.getByTestId('case-action-close'));
      fireEvent.change(await screen.findByTestId('close-reason'), { target: { value: 'Settled' } });
      fireEvent.click(screen.getByTestId('close-confirm'));
      fireEvent.change(await screen.findByTestId('close-force-reason'), {
        target: { value: 'Client withdrew' },
      });
      expect(screen.getByText(/still has .*open tasks/)).toBeTruthy();
      fireEvent.click(screen.getByTestId('close-confirm'));
      await waitFor(() => expect(screen.queryByTestId('close-case-dialog')).toBeNull());
      expect(bodies).toEqual([
        { reason: 'Settled', force: false },
        { reason: 'Settled', force: true, forceReason: 'Client withdrew' },
      ]);
    },
    SLOW,
  );

  it(
    'should let the office manager reopen or archive a closed file, and reassign it',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile({ ...FILE, status: 'CLOSED', closingDate: '2026-11-01' });
      const calls: string[] = [];
      server.use(
        http.post(api(`cases/${ID}/archive`), () => {
          calls.push('archive');
          return new HttpResponse(null, { status: 204 });
        }),
        http.get(api('users/directory'), () =>
          ok([
            {
              id: '01920000-0000-7000-8000-0000000000a9',
              fullName: 'Hana Senior',
              role: 'SENIOR_LAWYER',
            },
          ]),
        ),
        http.post(api(`cases/${ID}/reassign`), async ({ request }) => {
          calls.push(JSON.stringify(await request.json()));
          return ok([]);
        }),
      );
      renderApp(`/cases/${ID}`);
      await page();
      fireEvent.click(screen.getByTestId('case-actions'));
      expect(await screen.findByTestId('case-action-reopen')).toBeTruthy();
      expect(screen.queryByTestId('case-action-close')).toBeNull();
      fireEvent.click(screen.getByTestId('case-action-archive'));
      fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
      await waitFor(() => expect(calls).toEqual(['archive']));
      fireEvent.click(screen.getByTestId('case-actions'));
      fireEvent.click(await screen.findByTestId('case-action-reassign'));
      const select = await screen.findByTestId('reassign-lawyer');
      fireEvent.mouseDown(select.querySelector('input') ?? select);
      fireEvent.click(await screen.findByTitle('Hana Senior'));
      fireEvent.click(screen.getByTestId('reassign-confirm'));
      await waitFor(() =>
        expect(calls[1]).toBe(
          JSON.stringify({ newResponsibleLawyerId: '01920000-0000-7000-8000-0000000000a9' }),
        ),
      );
    },
    SLOW,
  );

  it(
    'should offer nothing to a lawyer not assigned to the file',
    async () => {
      setViewport(1280);
      asRole('LAWYER');
      serveFile();
      renderApp(`/cases/${ID}`);
      await page();
      expect(screen.queryByTestId('case-actions')).toBeNull();
      expect(screen.queryByTestId('case-edit')).toBeNull();
    },
    SLOW,
  );

  it(
    'should hide the actions from a trainee and the billing card without its terms',
    async () => {
      setViewport(1280);
      asRole('TRAINEE');
      serveFile({
        ...FILE,
        billingMethod: null,
        hourlyRate: null,
        fixedFee: null,
        retainerBalance: null,
      });
      renderApp(`/cases/${ID}`);
      await page();
      expect(screen.queryByTestId('case-actions')).toBeNull();
      expect(screen.queryByTestId('case-edit')).toBeNull();
      expect(screen.queryByTestId('case-card-billing')).toBeNull();
    },
    SLOW,
  );

  it(
    'should show the 404 page for a file the user cannot see',
    async () => {
      asRole('OFFICE_MANAGER');
      server.use(http.get(api(`cases/${ID}`), () => fail(404, 'RES-001')));
      renderApp(`/cases/${ID}`);
      expect(await screen.findByTestId('page-not-found', {}, { timeout: COLD })).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should show the 404 page for a malformed id without asking the API',
    async () => {
      asRole('OFFICE_MANAGER');
      let asked = false;
      server.use(
        http.get(api('cases/not-a-uuid'), () => {
          asked = true;
          return fail(404, 'RES-001');
        }),
      );
      renderApp('/cases/not-a-uuid');
      expect(await screen.findByTestId('page-not-found', {}, { timeout: COLD })).toBeTruthy();
      expect(asked).toBe(false);
    },
    SLOW,
  );

  it(
    'should show an error with a reference and retry when the file cannot load',
    async () => {
      asRole('OFFICE_MANAGER');
      let calls = 0;
      server.use(
        http.get(api(`cases/${ID}`), () => {
          calls += 1;
          return calls <= 2 ? fail(500, 'SYS-001') : ok(FILE);
        }),
      );
      renderApp(`/cases/${ID}`);
      const error = await screen.findByTestId('case-error', {}, { timeout: COLD });
      expect(within(error).getByText(/req-12345678/)).toBeTruthy();
      fireEvent.click(within(error).getByRole('button'));
      expect(await page()).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should make an archived file read-only',
    async () => {
      asRole('OFFICE_MANAGER');
      serveFile({ ...FILE, status: 'ARCHIVED' });
      renderApp(`/cases/${ID}`);
      await page();
      expect(screen.getByTestId('case-archived-banner')).toBeTruthy();
      expect(screen.queryByTestId('case-actions')).toBeNull();
      expect(screen.queryByTestId('case-edit')).toBeNull();
    },
    SLOW,
  );

  it(
    'should keep nothing of one file open when going to another that is already loaded (D-289)',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile();
      const other = '01920000-0000-7000-8000-0000000001f9';
      server.use(
        http.get(api(`cases/${other}`), () => ok({ ...FILE, id: other, title: 'Shop rent' })),
        http.get(api(`cases/${other}/sessions`), () => HttpResponse.json(EMPTY_PAGE)),
      );
      const { router } = renderApp(`/cases/${other}`);
      await page();
      await act(() => router.navigate(`/cases/${ID}`));
      await waitFor(() =>
        expect(within(screen.getByTestId('case-heading')).queryByText('Shop rent')).toBeNull(),
      );
      fireEvent.click(screen.getByTestId('case-edit'));
      expect(await screen.findByTestId('case-title-input')).toBeTruthy();
      await act(() => router.navigate(`/cases/${other}`));
      expect(within(screen.getByTestId('case-heading')).getByText('Shop rent')).toBeTruthy();
      expect(screen.queryByTestId('case-title-input')).toBeNull();
    },
    SLOW,
  );

  it(
    'should save an edit with only the changed fields',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile();
      let body: unknown;
      server.use(
        http.patch(api(`cases/${ID}`), async ({ request }) => {
          body = await request.json();
          return ok({ ...FILE, title: 'Olive grove boundary' });
        }),
      );
      renderApp(`/cases/${ID}`);
      await page();
      fireEvent.click(screen.getByTestId('case-edit'));
      const title = await screen.findByTestId('case-title-input');
      fireEvent.change(title, { target: { value: 'Olive grove boundary' } });
      fireEvent.click(screen.getByTestId('case-edit-save'));
      await waitFor(() => expect(body).toEqual({ title: 'Olive grove boundary' }));
      await waitFor(() =>
        expect(
          within(screen.getByTestId('case-heading')).getByText('Olive grove boundary'),
        ).toBeTruthy(),
      );
    },
    SLOW,
  );

  it(
    'should put API field errors on the form and start clean after a cancel',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile();
      server.use(
        http.patch(api(`cases/${ID}`), () =>
          fail(400, 'VAL-001', [{ field: 'title', message: 'validation.tooLong' }]),
        ),
      );
      // StrictMode, as in main.tsx: its dev remount must not wipe the form's starting values.
      renderApp(`/cases/${ID}`, 'en', { strict: true });
      await page();
      fireEvent.click(screen.getByTestId('case-edit'));
      fireEvent.change(await screen.findByTestId('case-title-input'), {
        target: { value: 'Rejected title' },
      });
      fireEvent.click(screen.getByTestId('case-edit-save'));
      const drawer = screen.getByTestId('case-edit-drawer');
      expect(await within(drawer).findByText('This is too long.')).toBeTruthy();
      expect(within(screen.getByTestId('case-heading')).getByText('Land dispute')).toBeTruthy();

      fireEvent.click(screen.getByTestId('case-edit-cancel'));
      await waitFor(() => expect(screen.queryByTestId('case-title-input')).toBeNull());
      fireEvent.click(screen.getByTestId('case-edit'));
      expect(((await screen.findByTestId('case-title-input')) as HTMLInputElement).value).toBe(
        'Land dispute',
      );
    },
    SLOW,
  );

  it(
    'should stay on the file and explain a refused delete',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile();
      server.use(http.delete(api(`cases/${ID}`), () => fail(422, 'BIZ-007')));
      const { router } = renderApp(`/cases/${ID}`);
      await page();
      fireEvent.click(screen.getByTestId('case-actions'));
      fireEvent.click(await screen.findByTestId('case-action-delete'));
      fireEvent.click(await screen.findByTestId('confirm-ok'));
      await waitFor(() => expect(document.querySelector('.ant-notification-notice')).toBeTruthy());
      expect(router.state.location.pathname).toBe(`/cases/${ID}`);
      expect(screen.getByTestId('page-case')).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should delete after confirmation and go back to the list',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER');
      serveFile();
      let deleted = false;
      server.use(
        http.delete(api(`cases/${ID}`), () => {
          deleted = true;
          return new HttpResponse(null, { status: 204 });
        }),
        http.get(api('cases'), () =>
          HttpResponse.json({
            success: true,
            data: [],
            meta: {
              timestamp: '2026-10-05T10:00:00.000Z',
              requestId: 'req-12345678',
              pagination: { page: 1, limit: 20, total: 0, totalPages: 0, hasMore: false },
            },
          }),
        ),
      );
      const { router } = renderApp(`/cases/${ID}`);
      await page();
      fireEvent.click(screen.getByTestId('case-actions'));
      fireEvent.click(await screen.findByTestId('case-action-delete'));
      fireEvent.click(await screen.findByTestId('confirm-ok'));
      await waitFor(() => expect(deleted).toBe(true));
      await waitFor(() => expect(router.state.location.pathname).toBe('/cases'));
    },
    SLOW,
  );

  it(
    'should render right to left in Arabic with the Arabic court name',
    async () => {
      setViewport(1280);
      asRole('OFFICE_MANAGER', USER.id, 'AR');
      serveFile();
      renderApp(`/cases/${ID}`, 'ar');
      await page();
      expect(document.documentElement.getAttribute('dir')).toBe('rtl');
      expect(screen.getByTestId('tab-details').textContent).toBe('التفاصيل');
      expect(
        within(screen.getByTestId('case-card-court')).getByText('محكمة بداية رام الله'),
      ).toBeTruthy();
    },
    SLOW,
  );

  it.each([['en'], ['ar']] as const)(
    'should have no accessibility violations (%s)',
    async (locale) => {
      setViewport(1280);
      asRole('OFFICE_MANAGER', USER.id, locale === 'ar' ? 'AR' : 'EN');
      serveFile();
      renderApp(`/cases/${ID}`, locale);
      const section = await page();
      const { violations } = await axe.run(section, {
        rules: { 'color-contrast': { enabled: false } },
      });
      expect(
        violations.map(
          (violation) =>
            `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`,
        ),
      ).toEqual([]);
    },
    AXE_SLOW,
  );
});
