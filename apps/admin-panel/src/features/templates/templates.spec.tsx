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
const meta = { timestamp: '2026-12-21T10:00:00.000Z', requestId: 'req-12345678' };
const ok = (data: unknown, status = 200) =>
  HttpResponse.json({ success: true, data, meta }, { status });
const page = (items: unknown[]) =>
  HttpResponse.json({
    success: true,
    data: items,
    meta: {
      ...meta,
      pagination: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false },
    },
  });

const TEMPLATE = {
  id: '01920000-0000-7000-8000-0000000008a1',
  nameAr: 'وكالة عامة',
  nameEn: 'General power of attorney',
  category: 'POA',
  language: 'AR',
  country: 'PALESTINE',
  isPlatform: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  body: '<p>{{client.fullName}}</p>',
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

function renderTemplates(locale: Locale = 'en') {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
  useAdminSession.setState({
    status: 'authenticated',
    accessToken: 'admin-access',
    admin: { id: TEMPLATE.id, fullName: 'Founder', email: 'founder@example.test' },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NexProvider>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/templates'] })} />
      </NexProvider>
    </QueryClientProvider>,
  );
}

describe('platform templates (D-284)', () => {
  it(
    'should list platform templates, edit one in the Arabic editor and show an unknown field under the body',
    { timeout: 40_000 },
    async () => {
      const patches: unknown[] = [];
      server.use(
        http.get(api('admin/templates'), () => page([TEMPLATE])),
        http.get(api(`admin/templates/${TEMPLATE.id}`), () => ok(TEMPLATE)),
        http.patch(api(`admin/templates/${TEMPLATE.id}`), async ({ request }) => {
          patches.push(await request.json());
          return HttpResponse.json(
            {
              success: false,
              error: {
                code: 'VAL-001',
                message: 'dev',
                details: [
                  {
                    field: 'body',
                    message: 'validation.unknownMergeField',
                    params: { field: 'file.colour' },
                  },
                ],
              },
              meta,
            },
            { status: 400 },
          );
        }),
      );
      renderTemplates();
      const pageEl = await screen.findByTestId('templates-page');
      expect(await within(pageEl).findByText('General power of attorney')).toBeTruthy();
      expect(within(pageEl).getByText('Palestine')).toBeTruthy();

      fireEvent.click(screen.getByTestId(`template-edit-${TEMPLATE.id}`));
      const body = await screen.findByTestId('template-body');
      expect(body.getAttribute('dir')).toBe('rtl');
      expect(body.innerHTML).toBe(TEMPLATE.body);
      fireEvent.change(screen.getByTestId('template-name-en'), {
        target: { value: 'Power of attorney' },
      });
      fireEvent.click(screen.getByTestId('template-confirm'));
      await waitFor(() => expect(patches).toHaveLength(1));
      expect(patches[0]).toMatchObject({ nameEn: 'Power of attorney', country: 'PALESTINE' });
      expect(
        await screen.findAllByText('The merge field file.colour is not known.'),
      ).not.toHaveLength(0);
    },
  );

  it(
    'should delete a platform template after confirming, in Arabic',
    { timeout: 30_000 },
    async () => {
      let deleted = 0;
      server.use(
        http.get(api('admin/templates'), () => page([TEMPLATE])),
        http.delete(api(`admin/templates/${TEMPLATE.id}`), () => {
          deleted += 1;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      renderTemplates('ar');
      fireEvent.click(await screen.findByTestId(`template-delete-${TEMPLATE.id}`));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'حذف' }));
      await waitFor(() => expect(deleted).toBe(1));
    },
  );
});
