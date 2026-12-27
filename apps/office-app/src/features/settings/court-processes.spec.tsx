import type { Locale } from '@nexlegtiq/shared-types';
import { NexProvider } from '@nexlegtiq/shared-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { CourtProcessesSection } from './components/CourtProcessesSection';
import { api, fail, http, ok, server, setupTestServer, signedIn } from '../../test/render-app';

setupTestServer();

const STEP = {
  id: '01920000-0000-7000-8000-0000000003b1',
  nameAr: 'تقديم لائحة الدعوى',
  nameEn: 'File the claim',
  description: null,
  typicalDurationDays: 0,
};
const PLATFORM = {
  id: '01920000-0000-7000-8000-0000000003a1',
  isPlatform: true,
  jurisdiction: 'PALESTINE',
  courtType: 'FIRST_INSTANCE',
  fileType: null,
  nameAr: 'دعوى حقوقية',
  nameEn: 'Civil claim',
  isActive: true,
  steps: [STEP],
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const OWN = {
  ...PLATFORM,
  id: '01920000-0000-7000-8000-0000000003a2',
  isPlatform: false,
  fileType: 'RETIRED_TYPE',
  nameEn: 'Our civil claim',
};

function renderSection(locale: Locale = 'en') {
  signedIn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NexProvider userLocale={locale}>
        <CourtProcessesSection />
      </NexProvider>
    </QueryClientProvider>,
  );
}

describe('Settings → Court processes (D-273)', () => {
  it('should copy a platform process and open the copy to edit', { timeout: 40_000 }, async () => {
    const patches: unknown[] = [];
    let copied = 0;
    server.use(
      http.get(api('court-processes'), () => ok([PLATFORM, OWN])),
      http.post(api(`court-processes/${PLATFORM.id}/copy`), () => {
        copied += 1;
        return ok(OWN, 201);
      }),
      http.patch(api(`court-processes/${OWN.id}`), async ({ request }) => {
        patches.push(await request.json());
        return ok(OWN);
      }),
    );
    renderSection();
    const section = await screen.findByTestId('settings-processes');
    expect(await within(section).findByText('Our civil claim')).toBeTruthy();
    expect(within(section).getByText('Platform')).toBeTruthy();

    fireEvent.click(screen.getByTestId(`process-copy-${PLATFORM.id}`));
    await waitFor(() => expect(copied).toBe(1));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByTestId('process-name-en'), {
      target: { value: 'Civil claim (ours)' },
    });
    fireEvent.click(within(dialog).getByTestId('process-step-add'));
    fireEvent.change(within(dialog).getByTestId('process-step-name-ar-1'), {
      target: { value: 'التبليغ' },
    });
    fireEvent.change(within(dialog).getByTestId('process-step-name-en-1'), {
      target: { value: 'Service' },
    });
    fireEvent.click(screen.getByTestId('process-confirm'));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toMatchObject({
      courtType: 'FIRST_INSTANCE',
      fileType: 'RETIRED_TYPE',
      nameEn: 'Civil claim (ours)',
      steps: [
        { id: STEP.id, nameEn: 'File the claim' },
        { nameAr: 'التبليغ', nameEn: 'Service', typicalDurationDays: 7 },
      ],
    });
  });

  it('should delete an office process after confirming', { timeout: 30_000 }, async () => {
    let deleted = 0;
    server.use(
      http.get(api('court-processes'), () => ok([OWN])),
      http.delete(api(`court-processes/${OWN.id}`), () => {
        deleted += 1;
        return new Response(null, { status: 204 });
      }),
    );
    renderSection('ar');
    fireEvent.click(await screen.findByTestId(`process-delete-${OWN.id}`));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'حذف' }));
    await waitFor(() => expect(deleted).toBe(1));
  });

  it('should keep the editor open on a refused save', { timeout: 30_000 }, async () => {
    server.use(
      http.get(api('court-processes'), () => ok([OWN])),
      http.patch(api(`court-processes/${OWN.id}`), () => fail(403, 'AUTH-100')),
    );
    renderSection();
    fireEvent.click(await screen.findByTestId(`process-edit-${OWN.id}`));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(screen.getByTestId('process-confirm'));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('should show a failed load with a retry', { timeout: 30_000 }, async () => {
    server.use(http.get(api('court-processes'), () => fail(500, 'SYS-001')));
    renderSection();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
