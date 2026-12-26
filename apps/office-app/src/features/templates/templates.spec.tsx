import { permissionsFor } from '@nexlegtiq/shared-types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import {
  api,
  fail,
  http,
  ok,
  renderApp,
  server,
  setupTestServer,
  signedIn,
} from '../../test/render-app';

setupTestServer();

const pagination = (total: number) => ({
  page: 1,
  limit: 20,
  total,
  totalPages: 1,
  hasMore: false,
});
const page = (items: unknown[]) =>
  Response.json({
    success: true,
    data: items,
    meta: {
      timestamp: '2026-12-21T10:00:00.000Z',
      requestId: 'req-12345678',
      pagination: pagination(items.length),
    },
  });

const PLATFORM = {
  id: '01920000-0000-7000-8000-0000000006a1',
  nameAr: 'إنذار عدلي',
  nameEn: 'Legal notice',
  category: 'LEGAL_NOTICE',
  language: 'AR',
  country: null,
  isPlatform: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const OWN = {
  ...PLATFORM,
  id: '01920000-0000-7000-8000-0000000006a2',
  nameEn: 'Our notice',
  isPlatform: false,
  body: '<p>{{client.fullName}}</p>',
};

describe('Settings → Document templates (D-284)', () => {
  it(
    'should list platform and office templates, filter them and duplicate a platform one into the editor',
    { timeout: 40_000 },
    async () => {
      const queries: string[] = [];
      let duplicated = 0;
      server.use(
        http.get(api('templates'), ({ request }) => {
          queries.push(new URL(request.url).search);
          return page([PLATFORM, OWN]);
        }),
        http.post(api(`templates/${PLATFORM.id}/duplicate`), () => {
          duplicated += 1;
          return ok(OWN, 201);
        }),
        http.get(api(`templates/${OWN.id}`), () => ok(OWN)),
      );
      signedIn({ role: 'SENIOR_LAWYER', permissions: [...permissionsFor('SENIOR_LAWYER')] });
      renderApp('/settings/templates');
      const pageEl = await screen.findByTestId('page-templates');
      expect(await within(pageEl).findByText('Our notice')).toBeTruthy();
      expect(within(pageEl).getByText('Platform')).toBeTruthy();
      expect(screen.queryByTestId(`template-edit-${PLATFORM.id}`)).toBeNull();

      fireEvent.change(within(screen.getByTestId('templates-search')).getByRole('searchbox'), {
        target: { value: 'notice' },
      });
      fireEvent.keyDown(within(screen.getByTestId('templates-search')).getByRole('searchbox'), {
        key: 'Enter',
      });
      await waitFor(() => expect(queries.at(-1)).toContain('search=notice'));

      fireEvent.click(screen.getByTestId(`template-duplicate-${PLATFORM.id}`));
      await waitFor(() => expect(duplicated).toBe(1));
      // The editor opens once the copy's body is loaded.
      const body = await screen.findByTestId('template-body');
      expect(body.getAttribute('dir')).toBe('rtl');
      expect(body.innerHTML).toBe(OWN.body);
    },
  );

  it(
    "should show the server's unknown merge field under the body and keep the editor open",
    { timeout: 40_000 },
    async () => {
      server.use(
        http.get(api('templates'), () => page([OWN])),
        http.get(api(`templates/${OWN.id}`), () => ok(OWN)),
        http.patch(api(`templates/${OWN.id}`), () =>
          fail(400, 'VAL-001', [
            {
              field: 'body',
              message: 'validation.unknownMergeField',
              params: { field: 'client.shoeSize' },
            },
          ]),
        ),
      );
      signedIn();
      renderApp('/settings/templates');
      fireEvent.click(await screen.findByTestId(`template-edit-${OWN.id}`));
      await screen.findByTestId('template-body');
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByTestId('template-name-en'), {
        target: { value: 'Notice' },
      });
      fireEvent.click(screen.getByTestId('template-confirm'));
      expect(
        await within(dialog).findAllByText('The merge field client.shoeSize is not known.'),
      ).not.toHaveLength(0);
      expect(screen.getByRole('dialog')).toBeTruthy();
    },
  );

  it(
    'should create an office template with the fields of the form',
    { timeout: 40_000 },
    async () => {
      const posts: unknown[] = [];
      server.use(
        http.get(api('templates'), () => page([])),
        http.post(api('templates'), async ({ request }) => {
          posts.push(await request.json());
          return ok(OWN, 201);
        }),
      );
      signedIn();
      renderApp('/settings/templates');
      fireEvent.click(await screen.findByTestId('template-add'));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByTestId('template-name-ar'), {
        target: { value: 'عقد عمل' },
      });
      fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Category' }));
      fireEvent.click(await screen.findByTitle('Employment'));
      const body = within(dialog).getByTestId('template-body');
      body.innerHTML = '<p>Employee: </p>';
      fireEvent.input(body);
      fireEvent.click(screen.getByTestId('template-confirm'));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({
        nameAr: 'عقد عمل',
        category: 'EMPLOYMENT',
        language: 'EN',
        body: '<p>Employee: </p>',
      });
    },
  );

  it('should not offer the page to a lawyer', async () => {
    signedIn({ role: 'LAWYER', permissions: [...permissionsFor('LAWYER')] });
    renderApp('/settings/templates');
    expect(await screen.findByTestId('page-forbidden')).toBeTruthy();
  });
});
