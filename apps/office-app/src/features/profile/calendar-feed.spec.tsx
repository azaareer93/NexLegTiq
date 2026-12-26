import type { CalendarFeed, NotificationPreferences } from '@nexlegtiq/shared-contracts';
import { permissionsFor } from '@nexlegtiq/shared-types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';

import { feedLinks } from './api/use-calendar-feed';
import {
  api,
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

const COLD = 20_000;
const SLOW = 60_000;
const TOKEN = 'Abc_123-'.repeat(5) + 'xyz';
const PATH = `/api/v1/ics/${TOKEN}.ics`;
const NONE: CalendarFeed = {
  active: false,
  includeTasks: true,
  includeClientNames: false,
  createdAt: null,
  lastFetchedAt: null,
};
const ACTIVE: CalendarFeed = { ...NONE, active: true, createdAt: '2026-12-20T10:00:00.000Z' };
const PREFS: NotificationPreferences = [{ category: 'HEARINGS', inApp: true, email: true }];

function serve(initial: CalendarFeed = NONE) {
  const calls: { method: string; body: unknown }[] = [];
  let feed = initial;
  const record = async (request: Request) => {
    const text = await request.text();
    calls.push({ method: request.method, body: text ? JSON.parse(text) : null });
  };
  server.use(
    http.get(api('users/me'), () =>
      ok({
        id: USER.id,
        fullName: USER.fullName,
        email: USER.email,
        role: USER.role,
        phone: null,
        uiLanguage: 'EN',
        timezone: null,
        digitStyle: 'WESTERN',
        avatar: null,
      }),
    ),
    http.get(api('notifications/preferences'), () => ok(PREFS)),
    http.get(api('users/me/calendar-feed'), () => ok(feed)),
    http.post(api('users/me/calendar-feed'), async ({ request }) => {
      await record(request);
      const body = (calls.at(-1)?.body ?? {}) as Partial<CalendarFeed>;
      feed = { ...feed, ...body, active: true, createdAt: '2026-12-21T10:00:00.000Z' };
      return ok({ ...feed, path: PATH }, 201);
    }),
    http.patch(api('users/me/calendar-feed'), async ({ request }) => {
      await record(request);
      feed = { ...feed, ...(calls.at(-1)?.body as object) };
      return ok(feed);
    }),
    http.delete(api('users/me/calendar-feed'), async ({ request }) => {
      await record(request);
      feed = NONE;
      return new Response(null, { status: 204 });
    }),
  );
  return calls;
}

async function openCard(locale: 'en' | 'ar' = 'en'): Promise<HTMLElement> {
  setViewport(1280);
  signedIn(locale === 'ar' ? { uiLanguage: 'AR' } : {});
  renderApp('/profile', locale);
  return screen.findByTestId('profile-calendar', {}, { timeout: COLD });
}

describe('Profile → calendar subscription (D-286)', () => {
  it('should build the https and webcal links from the API origin', () => {
    expect(feedLinks(PATH, 'https://api.nexlegtiq.test')).toEqual({
      https: `https://api.nexlegtiq.test${PATH}`,
      webcal: `webcal://api.nexlegtiq.test${PATH}`,
    });
  });

  it(
    'should make a link with the chosen options and show it once, with copy, open and app steps',
    async () => {
      const calls = serve();
      const card = await openCard();
      fireEvent.click(await within(card).findByTestId('calendar-feed-includeTasks'));
      fireEvent.click(within(card).getByTestId('calendar-feed-create'));
      const link = await within(card).findByTestId('calendar-feed-link');
      expect(calls).toEqual([
        { method: 'POST', body: { includeTasks: false, includeClientNames: false } },
      ]);
      expect(within(link).getByTestId('calendar-feed-url').textContent).toBe(
        `http://localhost:3000${PATH}`,
      );
      expect(within(link).getByTestId('calendar-feed-open').getAttribute('href')).toBe(
        `webcal://localhost:3000${PATH}`,
      );
      expect(within(link).getByText('Google Calendar')).toBeTruthy();
      expect(within(card).getByTestId('calendar-feed-revoke')).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should save an option of an active feed at once, and replace or turn off the link after confirming',
    async () => {
      const calls = serve({ ...ACTIVE, lastFetchedAt: '2026-12-21T08:00:00.000Z' });
      const card = await openCard();
      expect((await within(card).findByTestId('calendar-feed-status')).textContent).toMatch(
        /last read it/,
      );
      expect(within(card).queryByTestId('calendar-feed-link')).toBeNull();
      fireEvent.click(within(card).getByTestId('calendar-feed-includeClientNames'));
      await waitFor(() =>
        expect(calls).toEqual([{ method: 'PATCH', body: { includeClientNames: true } }]),
      );

      fireEvent.click(within(card).getByTestId('calendar-feed-rotate'));
      fireEvent.click(await screen.findByTestId('confirm-ok'));
      await within(card).findByTestId('calendar-feed-link');
      expect(calls[1]).toEqual({
        method: 'POST',
        body: { includeTasks: true, includeClientNames: true },
      });

      fireEvent.click(within(card).getByTestId('calendar-feed-revoke'));
      const dialogs = await screen.findAllByTestId('confirm-ok');
      fireEvent.click(dialogs.at(-1) as HTMLElement);
      await within(card).findByTestId('calendar-feed-create');
      expect(calls[2]).toEqual({ method: 'DELETE', body: null });
      expect(within(card).queryByTestId('calendar-feed-link')).toBeNull();
    },
    SLOW,
  );

  it(
    'should say when no calendar app has read the link yet',
    async () => {
      serve(ACTIVE);
      const card = await openCard();
      expect((await within(card).findByTestId('calendar-feed-status')).textContent).toMatch(
        /has read it yet/,
      );
    },
    SLOW,
  );

  it(
    'should not offer the feed to a user who sees no cases',
    async () => {
      serve();
      setViewport(1280);
      signedIn({
        role: 'ADMIN',
        permissions: permissionsFor('ADMIN').filter(
          (p) => !p.startsWith('view:') || !p.endsWith(':cases'),
        ),
      });
      renderApp('/profile', 'en');
      await screen.findByTestId('profile-personal', {}, { timeout: COLD });
      expect(screen.queryByTestId('profile-calendar')).toBeNull();
    },
    SLOW,
  );

  it('should have no accessibility violations in Arabic with the link shown', async () => {
    serve();
    const card = await openCard('ar');
    fireEvent.click(await within(card).findByTestId('calendar-feed-create'));
    await within(card).findByTestId('calendar-feed-link');
    expect(within(card).getByText('رابط التقويم الخاص بك')).toBeTruthy();
    const { violations } = await axe.run(card, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(violations.map((violation) => violation.id)).toEqual([]);
  }, 180_000);
});
