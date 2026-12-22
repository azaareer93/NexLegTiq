import type { EvidenceSuggestion, FileClaim } from '@nexlegtiq/shared-contracts';
import type { Locale } from '@nexlegtiq/shared-types';
import { permissionsFor } from '@nexlegtiq/shared-types';
import { NexProvider, PermissionsProvider } from '@nexlegtiq/shared-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { EvidenceTab } from './EvidenceTab';
import { api, fail, http, ok, server, setupTestServer, signedIn } from '../../../test/render-app';

setupTestServer();

const FILE = '01920000-0000-7000-8000-0000000001f1';
const C1 = '01920000-0000-7000-8000-0000000004a1';
const C2 = '01920000-0000-7000-8000-0000000004a2';
const S1 = '01920000-0000-7000-8000-0000000004b1';
const S2 = '01920000-0000-7000-8000-0000000004b2';
const S3 = '01920000-0000-7000-8000-0000000004b3';
const DOC = '01920000-0000-7000-8000-0000000004c1';
const JOB = '01920000-0000-7000-8000-0000000004d1';
const AT = '2026-12-22T09:00:00.000Z';

const claim = (id: string, text: string, kind: FileClaim['kind'] = 'CLAIM'): FileClaim => ({
  id,
  fileId: FILE,
  kind,
  text,
  createdAt: AT,
  updatedAt: AT,
});
const suggestion = (over: Partial<EvidenceSuggestion>): EvidenceSuggestion => ({
  id: S1,
  claimId: C1,
  kind: 'SUPPORT',
  document: { id: DOC, name: 'Lease.pdf', versionNumber: 1 },
  excerpt: 'Rent is due on the first day of each month',
  strength: 'STRONG',
  rationale: 'The lease sets the due date.',
  status: 'PROPOSED',
  language: 'EN',
  model: 'test-model',
  decidedById: null,
  decidedAt: null,
  createdAt: AT,
  ...over,
});
const SUGGESTIONS = [
  suggestion({}),
  suggestion({
    id: S2,
    kind: 'MISSING',
    document: null,
    excerpt: null,
    strength: null,
    rationale: 'A receipt of the last payment',
  }),
  suggestion({ id: S3, status: 'REJECTED', rationale: 'Rejected one' }),
];
const job = (status: string) => ({
  id: JOB,
  type: 'EVIDENCE',
  status,
  sourceType: null,
  sourceId: null,
  errorCode: status === 'FAILED' ? 'AI-001' : null,
  result: null,
  createdAt: AT,
  updatedAt: AT,
  finishedAt: null,
});

const claimsUrl = api(`cases/${FILE}/claims`);
const suggestionsUrl = api(`cases/${FILE}/evidence-suggestions`);

function renderTab({ canEdit = true, locale = 'en' as Locale, ai = true } = {}) {
  const permissions = permissionsFor('OFFICE_MANAGER').filter((p) => ai || p !== 'use:ai');
  signedIn({ permissions: [...permissions] });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NexProvider userLocale={locale}>
        <PermissionsProvider permissions={permissions}>
          <EvidenceTab fileId={FILE} canEdit={canEdit} />
        </PermissionsProvider>
      </NexProvider>
    </QueryClientProvider>,
  );
}

describe('EvidenceTab', () => {
  it('should add, edit and delete claims', { timeout: 30_000 }, async () => {
    let claims = [claim(C1, 'The tenant did not pay rent')];
    const calls: string[] = [];
    server.use(
      http.get(claimsUrl, () => ok(claims)),
      http.get(suggestionsUrl, () => ok([])),
      http.post(claimsUrl, async ({ request }) => {
        calls.push(`POST ${JSON.stringify(await request.json())}`);
        claims = [...claims, claim(C2, 'Payment was made in cash', 'DEFENSE')];
        return ok(claims[1], 201);
      }),
      http.patch(`${claimsUrl}/${C1}`, async ({ request }) => {
        calls.push(`PATCH ${JSON.stringify(await request.json())}`);
        claims = [claim(C1, 'Rent unpaid since May'), ...claims.slice(1)];
        return ok(claims[0]);
      }),
      http.delete(`${claimsUrl}/${C2}`, () => {
        calls.push('DELETE');
        claims = claims.slice(0, 1);
        return new Response(null, { status: 204 });
      }),
    );
    renderTab();

    expect(await screen.findByText('The tenant did not pay rent')).toBeTruthy();
    fireEvent.change(screen.getByTestId('claim-new-text'), {
      target: { value: 'Payment was made in cash' },
    });
    fireEvent.mouseDown(within(screen.getByTestId('claim-new')).getByRole('combobox'));
    fireEvent.click(await screen.findByTitle('Defence'));
    fireEvent.click(screen.getByTestId('claim-new-submit'));
    expect(await screen.findByText('Payment was made in cash')).toBeTruthy();

    const first = screen.getByTestId(`claim-${C1}`);
    fireEvent.click(within(first).getByTestId('claim-edit'));
    fireEvent.change(within(first).getByTestId('claim-edit-form-text'), {
      target: { value: 'Rent unpaid since May' },
    });
    fireEvent.click(within(first).getByTestId('claim-edit-form-submit'));
    expect(await screen.findByText('Rent unpaid since May')).toBeTruthy();

    fireEvent.click(within(screen.getByTestId(`claim-${C2}`)).getByTestId('claim-delete'));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(screen.queryByText('Payment was made in cash')).toBeNull());

    expect(calls).toEqual([
      'POST {"kind":"DEFENSE","text":"Payment was made in cash"}',
      'PATCH {"kind":"CLAIM","text":"Rent unpaid since May"}',
      'DELETE',
    ]);
  });

  it(
    'should suggest evidence, then accept a support and dismiss a missing item',
    { timeout: 30_000 },
    async () => {
      let suggestions: EvidenceSuggestion[] = [];
      let status = 'RUNNING';
      const posted: unknown[] = [];
      const decided: unknown[] = [];
      server.use(
        http.get(claimsUrl, () => ok([claim(C1, 'The tenant did not pay rent')])),
        http.get(suggestionsUrl, () => ok(suggestions)),
        http.post(suggestionsUrl, async ({ request }) => {
          posted.push(await request.json());
          return ok({ jobId: JOB, status: 'QUEUED' }, 202);
        }),
        http.get(api(`jobs/${JOB}`), () => {
          const answer = job(status);
          status = 'SUCCEEDED';
          suggestions = SUGGESTIONS;
          return ok(answer);
        }),
        http.patch(`${suggestionsUrl}/:id`, async ({ request, params }) => {
          const body = (await request.json()) as { status: EvidenceSuggestion['status'] };
          decided.push({ id: params['id'], ...body });
          suggestions = suggestions.map((s) => (s.id === params['id'] ? { ...s, ...body } : s));
          return ok(suggestions.find((s) => s.id === params['id']));
        }),
      );
      renderTab();

      expect(await screen.findByTestId('evidence-no-linked')).toBeTruthy();
      expect(screen.getByTestId('ai-disclaimer')).toBeTruthy();
      fireEvent.click(screen.getByTestId('evidence-suggest'));
      expect(await screen.findByTestId('evidence-pending')).toBeTruthy();
      expect(
        await screen.findByTestId(`evidence-support-${S1}`, {}, { timeout: 10_000 }),
      ).toBeTruthy();
      expect(posted).toEqual([{ language: 'EN' }]);
      expect(screen.getByTestId(`evidence-excerpt-${S1}`).textContent).toContain('Rent is due');
      expect(screen.getByText('Strong')).toBeTruthy();
      expect(screen.getByText('A receipt of the last payment')).toBeTruthy();
      expect(screen.queryByText('Rejected one')).toBeNull();

      fireEvent.click(screen.getByTestId(`evidence-accept-${S1}`));
      expect(await screen.findByTestId('evidence-linked')).toBeTruthy();
      expect(screen.queryByTestId('evidence-no-linked')).toBeNull();
      expect(screen.getByTestId(`evidence-reject-${S1}`).textContent).toContain('Unlink');

      fireEvent.click(screen.getByTestId(`evidence-dismiss-${S2}`));
      await waitFor(() => expect(screen.queryByText('A receipt of the last payment')).toBeNull());
      expect(decided).toEqual([
        { id: S1, status: 'ACCEPTED' },
        { id: S2, status: 'REJECTED' },
      ]);
    },
  );

  it('should show a failed run with its error', { timeout: 30_000 }, async () => {
    server.use(
      http.get(claimsUrl, () => ok([claim(C1, 'A claim')])),
      http.get(suggestionsUrl, () => ok([])),
      http.post(suggestionsUrl, () => ok({ jobId: JOB, status: 'QUEUED' }, 202)),
      http.get(api(`jobs/${JOB}`), () => ok(job('FAILED'))),
    );
    renderTab();
    fireEvent.click(await screen.findByTestId('evidence-suggest'));
    expect(await screen.findByTestId('evidence-failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(await screen.findByTestId('evidence-suggest')).toBeTruthy();
  });

  it('should show the quota hint when the office ran out', async () => {
    server.use(
      http.get(claimsUrl, () => ok([claim(C1, 'A claim')])),
      http.get(suggestionsUrl, () => ok([])),
      http.post(suggestionsUrl, () => fail(403, 'AUTH-103')),
    );
    renderTab();
    fireEvent.click(await screen.findByTestId('evidence-suggest'));
    expect(await screen.findByTestId('evidence-quota')).toBeTruthy();
  });

  it('should say so when AI is off for the office', async () => {
    server.use(
      http.get(claimsUrl, () => ok([claim(C1, 'A claim')])),
      http.get(suggestionsUrl, () => fail(403, 'AI-005')),
    );
    renderTab();
    expect(await screen.findByTestId('evidence-ai-off')).toBeTruthy();
    expect(screen.queryByTestId('evidence-suggest')).toBeNull();
    expect(screen.queryByTestId('ai-disclaimer')).toBeNull();
  });

  it('should show claims read-only without edit rights or AI', async () => {
    const asked = vi.fn();
    server.use(
      http.get(claimsUrl, () => ok([claim(C1, 'A claim')])),
      http.get(suggestionsUrl, () => {
        asked();
        return ok([]);
      }),
    );
    renderTab({ canEdit: false, ai: false });
    expect(await screen.findByText('A claim')).toBeTruthy();
    expect(screen.queryByTestId('claim-new')).toBeNull();
    expect(screen.queryByTestId('claim-edit')).toBeNull();
    expect(screen.queryByTestId('evidence-suggest')).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it('should open a suggested document', async () => {
    const opened = vi.fn();
    server.use(
      http.get(claimsUrl, () => ok([claim(C1, 'A claim')])),
      http.get(suggestionsUrl, () => ok(SUGGESTIONS)),
      http.get(api('ai/usage'), () => ok({ used: 0, quota: 100, remaining: 100, resetsAt: AT })),
      http.get(api(`documents/${DOC}`), () => {
        opened();
        return fail(404, 'RES-001');
      }),
    );
    renderTab({ canEdit: false });
    fireEvent.click(await screen.findByTestId(`evidence-open-${S1}`));
    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect(screen.queryByTestId(`evidence-accept-${S1}`)).toBeNull();
  });

  it('should render in Arabic, right to left', async () => {
    server.use(
      http.get(claimsUrl, () => ok([])),
      http.get(suggestionsUrl, () => ok([])),
    );
    renderTab({ locale: 'ar' });
    expect(await screen.findByText('لا توجد ادعاءات أو دفوع بعد')).toBeTruthy();
    expect(screen.getByTestId<HTMLButtonElement>('evidence-suggest').disabled).toBe(true);
    expect(document.documentElement.dir).toBe('rtl');
  });
});
