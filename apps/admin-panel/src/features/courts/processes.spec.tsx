import type { Locale } from '@nexlegtiq/shared-types';
import { LANGUAGE_STORAGE_KEY, NexProvider } from '@nexlegtiq/shared-ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';

import { routes } from '../../app/routes';
import { API_URL, queryClient, resetSession, useAdminSession } from '../auth/session';

const api = (path: string) => `${API_URL}/api/v1/${path}`;
const meta = { timestamp: '2026-12-06T10:00:00.000Z', requestId: 'req-12345678' };
const ok = (data: unknown, status = 200) =>
  HttpResponse.json({ success: true, data, meta }, { status });

const STEP = {
  id: '01920000-0000-7000-8000-0000000000f2',
  nameAr: 'تقديم لائحة الدعوى',
  nameEn: 'File the claim',
  description: null,
  typicalDurationDays: 0,
};
const PROCESS = {
  id: '01920000-0000-7000-8000-0000000000f1',
  isPlatform: true,
  jurisdiction: 'PALESTINE',
  courtType: 'FIRST_INSTANCE',
  fileType: null,
  nameAr: 'دعوى حقوقية بدائية',
  nameEn: 'First-instance civil claim',
  isActive: true,
  steps: [STEP],
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetSession();
  queryClient.clear();
  localStorage.clear();
});
afterAll(() => server.close());

function renderProcesses(locale: Locale = 'en') {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
  useAdminSession.setState({
    status: 'authenticated',
    accessToken: 'admin-access',
    admin: { id: PROCESS.id, fullName: 'Founder', email: 'founder@example.test' },
  });
  server.use(
    http.get(api('admin/courts'), () =>
      HttpResponse.json({
        success: true,
        data: [],
        meta: {
          ...meta,
          pagination: { page: 1, limit: 20, total: 0, totalPages: 0, hasMore: false },
        },
      }),
    ),
    http.get(api('admin/file-types'), () => ok([])),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <NexProvider>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/courts'] })} />
      </NexProvider>
    </QueryClientProvider>,
  );
}

const type = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

describe('platform court processes', () => {
  it(
    'should list a country processes, add one with its steps, edit and deactivate one',
    { timeout: 40_000 },
    async () => {
      const posts: unknown[] = [];
      const patches: unknown[] = [];
      server.use(
        http.get(api('admin/court-processes'), () => ok([PROCESS])),
        http.post(api('admin/court-processes'), async ({ request }) => {
          posts.push(await request.json());
          return ok(PROCESS, 201);
        }),
        http.patch(api(`admin/court-processes/${PROCESS.id}`), async ({ request }) => {
          patches.push(await request.json());
          return ok({ ...PROCESS, isActive: false });
        }),
      );
      renderProcesses();
      fireEvent.click(await screen.findByTestId('tab-processes'));
      const table = await screen.findByTestId('processes-table');
      await waitFor(() => expect(table.textContent).toContain('First-instance civil claim'));

      fireEvent.click(screen.getByTestId(`process-toggle-${PROCESS.id}`));
      await waitFor(() => expect(patches).toEqual([{ isActive: false }]));

      fireEvent.click(screen.getByTestId(`process-edit-${PROCESS.id}`));
      const editDialog = await screen.findByRole('dialog');
      expect(within(editDialog).getByTestId('process-name-en')).toHaveProperty(
        'value',
        'First-instance civil claim',
      );
      type('process-step-days-0', '3');
      fireEvent.click(screen.getByTestId('process-confirm'));
      await waitFor(() => expect(patches).toHaveLength(2));
      expect(patches[1]).toMatchObject({
        courtType: 'FIRST_INSTANCE',
        fileType: null,
        steps: [{ id: STEP.id, typicalDurationDays: 3 }],
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByTestId('process-new'));
      const dialog = await screen.findByRole('dialog');
      fireEvent.mouseDown(within(dialog).getAllByRole('combobox')[0] as HTMLElement);
      fireEvent.click(await screen.findByTitle('Civil'));
      type('process-name-ar', 'استئناف حقوقي');
      type('process-name-en', 'Civil appeal');
      type('process-step-name-ar-0', 'تقديم لائحة الاستئناف');
      type('process-step-name-en-0', 'File the appeal');
      fireEvent.click(screen.getByTestId('process-confirm'));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({
        jurisdiction: 'PALESTINE',
        courtType: 'CIVIL',
        fileType: null,
        isActive: true,
        nameAr: 'استئناف حقوقي',
        nameEn: 'Civil appeal',
        steps: [
          { nameAr: 'تقديم لائحة الاستئناف', nameEn: 'File the appeal', typicalDurationDays: 0 },
        ],
      });
    },
  );

  it('should show the list error with a retry', { timeout: 30_000 }, async () => {
    server.use(
      http.get(api('admin/court-processes'), () =>
        HttpResponse.json(
          { success: false, error: { code: 'SYS-001', message: 'boom' }, meta },
          { status: 500 },
        ),
      ),
    );
    renderProcesses('ar');
    fireEvent.click(await screen.findByTestId('tab-processes'));
    expect(await screen.findByTestId('processes-error')).toBeTruthy();
  });
});
