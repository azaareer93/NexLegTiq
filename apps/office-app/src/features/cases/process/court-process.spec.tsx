import type { FileProcessTracker, TrackedStep } from '@nexlegtiq/shared-contracts';
import type { Locale } from '@nexlegtiq/shared-types';
import { NexProvider } from '@nexlegtiq/shared-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { CourtProcessCard, stepStatus } from './CourtProcessCard';
import { api, fail, http, ok, server, setupTestServer, signedIn } from '../../../test/render-app';

setupTestServer();

const FILE = '01920000-0000-7000-8000-0000000001f1';
const PROCESS_ID = '01920000-0000-7000-8000-0000000003a1';
const S1 = '01920000-0000-7000-8000-0000000003b1';
const S2 = '01920000-0000-7000-8000-0000000003b2';

const base = { description: null, completedBy: null, note: null };
const step = (over: Partial<TrackedStep>): TrackedStep => ({
  ...base,
  id: S1,
  nameAr: 'تقديم لائحة الدعوى',
  nameEn: 'File the claim',
  typicalDurationDays: 0,
  completedOn: null,
  expectedOn: '2026-12-01',
  isCurrent: false,
  isOverdue: false,
  ...over,
});

const tracker = (steps: TrackedStep[]): FileProcessTracker => ({
  id: '01920000-0000-7000-8000-0000000003c1',
  processId: PROCESS_ID,
  courtType: 'FIRST_INSTANCE',
  nameAr: 'دعوى حقوقية',
  nameEn: 'Civil claim',
  startedOn: '2026-11-20',
  currentStepId: steps.find((s) => s.isCurrent)?.id ?? null,
  steps,
  updatedAt: '2026-12-01T10:00:00.000Z',
});

const FRESH = tracker([
  step({ isCurrent: true, isOverdue: true }),
  step({ id: S2, nameAr: 'التبليغ', nameEn: 'Service', expectedOn: '2026-12-15' }),
]);
const ADVANCED = tracker([
  step({ completedOn: '2026-11-25', expectedOn: null }),
  step({ id: S2, nameAr: 'التبليغ', nameEn: 'Service', isCurrent: true }),
]);

const SUGGESTION = {
  id: PROCESS_ID,
  isPlatform: true,
  jurisdiction: 'PALESTINE',
  courtType: 'FIRST_INSTANCE',
  fileType: null,
  nameAr: 'دعوى حقوقية',
  nameEn: 'Civil claim',
  isActive: true,
  steps: [{ id: S1, nameAr: 'أ', nameEn: 'A', description: null, typicalDurationDays: 0 }],
  updatedAt: '2026-12-01T10:00:00.000Z',
};

function renderCard(canEdit = true, locale: Locale = 'en') {
  signedIn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NexProvider userLocale={locale}>
        <CourtProcessCard fileId={FILE} canEdit={canEdit} />
      </NexProvider>
    </QueryClientProvider>,
  );
}

const processUrl = api(`cases/${FILE}/process`);

describe('stepStatus', () => {
  it('should map done, current, overdue and later steps', () => {
    expect(stepStatus(step({ completedOn: '2026-11-25' }))).toBe('finish');
    expect(stepStatus(step({ isCurrent: true }))).toBe('process');
    expect(stepStatus(step({ isCurrent: true, isOverdue: true }))).toBe('error');
    expect(stepStatus(step({}))).toBe('wait');
  });
});

describe('CourtProcessCard', () => {
  it('should start a suggested process', { timeout: 30_000 }, async () => {
    const puts: unknown[] = [];
    server.use(
      http.get(processUrl, () => ok({ tracker: null, suggestions: [SUGGESTION] })),
      http.put(processUrl, async ({ request }) => {
        puts.push(await request.json());
        return ok(FRESH);
      }),
    );
    renderCard();
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Choose a court process' }));
    fireEvent.click(await screen.findByTitle(/Civil claim.* — First instance/));
    fireEvent.click(screen.getByTestId('process-start'));
    await waitFor(() => expect(puts).toEqual([{ processId: PROCESS_ID }]));
    const card = await screen.findByTestId('process-tracker');
    expect(card.textContent).toContain('File the claim');
    expect(card.textContent).toContain('Overdue');
    expect(card.textContent).toContain('Expected');
  });

  it("should show a step's note under it", async () => {
    const noted = tracker([step({ isCurrent: true, description: 'Source: the law' })]);
    server.use(http.get(processUrl, () => ok({ tracker: noted, suggestions: [] })));
    renderCard();
    expect((await screen.findByTestId('process-tracker')).textContent).toContain('Source: the law');
  });

  it('should complete the current step after confirming', { timeout: 30_000 }, async () => {
    const posts: unknown[] = [];
    server.use(
      http.get(processUrl, () => ok({ tracker: FRESH, suggestions: [] })),
      http.post(`${processUrl}/steps/${S1}/complete`, async ({ request }) => {
        posts.push(await request.json());
        return ok(ADVANCED);
      }),
    );
    renderCard();
    fireEvent.click(await screen.findByTestId('process-complete'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Note (optional)'), {
      target: { value: ' filed ' },
    });
    fireEvent.click(screen.getByTestId('process-complete-confirm'));
    await waitFor(() => expect(posts).toEqual([{ note: 'filed' }]));
    await waitFor(() =>
      expect(screen.getByTestId('process-tracker').textContent).toContain('Completed'),
    );
  });

  it('should undo the last completed step after confirming', { timeout: 30_000 }, async () => {
    let undone = 0;
    server.use(
      http.get(processUrl, () => ok({ tracker: ADVANCED, suggestions: [] })),
      http.delete(`${processUrl}/steps/${S1}/complete`, () => {
        undone += 1;
        return ok(FRESH);
      }),
    );
    renderCard();
    fireEvent.click(await screen.findByTestId('process-undo'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Undo last step' }));
    await waitFor(() => expect(undone).toBe(1));
  });

  it('should show the error of a refused step', { timeout: 30_000 }, async () => {
    server.use(
      http.get(processUrl, () => ok({ tracker: ADVANCED, suggestions: [] })),
      http.delete(`${processUrl}/steps/${S1}/complete`, () => fail(422, 'BIZ-030')),
    );
    renderCard();
    fireEvent.click(await screen.findByTestId('process-undo'));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Undo last step' }),
    );
    expect(await screen.findByText(/completed and undone in order/)).toBeTruthy();
  });

  it(
    'should change a process not yet under way, in Arabic, and show a refusal',
    { timeout: 30_000 },
    async () => {
      server.use(
        http.get(processUrl, () => ok({ tracker: FRESH, suggestions: [SUGGESTION] })),
        http.put(processUrl, () => fail(422, 'BIZ-031')),
      );
      renderCard(true, 'ar');
      fireEvent.click(await screen.findByRole('button', { name: 'تغيير الإجراء' }));
      fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'اختر إجراءً قضائيًا' }));
      fireEvent.click(await screen.findByTitle(/دعوى حقوقية/));
      fireEvent.click(screen.getByTestId('process-start'));
      expect(await screen.findByText(/قيد التنفيذ/)).toBeTruthy();
    },
  );

  it('should be read-only without edit rights, in Arabic', { timeout: 30_000 }, async () => {
    server.use(http.get(processUrl, () => ok({ tracker: null, suggestions: [SUGGESTION] })));
    renderCard(false, 'ar');
    expect(await screen.findByText('لم يُبدأ إجراء قضائي على هذا الملف.')).toBeTruthy();
    expect(screen.queryByTestId('process-start')).toBeNull();
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
  });

  it(
    'should show the finished state and a retry on a failed load',
    { timeout: 30_000 },
    async () => {
      let calls = 0;
      server.use(
        http.get(processUrl, () => {
          calls += 1;
          return calls === 1
            ? fail(500, 'SYS-001')
            : ok({
                tracker: tracker([step({ completedOn: '2026-11-25', expectedOn: null })]),
                suggestions: [],
              });
        }),
      );
      renderCard();
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('All steps completed')).toBeTruthy();
    },
  );
});
