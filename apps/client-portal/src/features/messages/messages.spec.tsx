import type { PortalMessage } from '@nexlegtiq/shared-contracts';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { setupServer } from 'msw/node';

import {
  FILE_ID,
  OFFICE_ID,
  SESSION,
  api,
  expectAccessible,
  fail,
  ok,
  renderApp,
} from '../../test/render-app';
import { resetSession } from '../auth/session';

const THREAD = '01920000-0000-7000-8000-000000000501';
const M1 = '01920000-0000-7000-8000-000000000511';
const M2 = '01920000-0000-7000-8000-000000000512';
const M3 = '01920000-0000-7000-8000-000000000513';

const FILE = {
  id: FILE_ID,
  officeId: OFFICE_ID,
  officeName: 'مكتب العدالة',
  fileNumber: '2026/014',
  title: 'Haddad v. Nasser',
  status: 'OPEN',
  lawyerName: 'Sami Khalil',
  nextHearing: null,
  timeline: [],
};
const message = (over: Partial<PortalMessage>): PortalMessage => ({
  id: M1,
  body: 'Hello, any news?',
  side: 'CLIENT',
  senderName: 'Rana Haddad',
  createdAt: '2026-12-20T08:00:00.000Z',
  readAt: '2026-12-20T08:30:00.000Z',
  ...over,
});
const OFFICE_REPLY = message({
  id: M2,
  body: 'The hearing is on Sunday.',
  side: 'OFFICE',
  senderName: 'Sami Khalil',
  createdAt: '2026-12-20T09:00:00.000Z',
  readAt: null,
});

const conversationUrl = api(`portal/files/${FILE_ID}/messages`);
const server = setupServer(
  http.post(api('portal/auth/refresh'), () => ok(SESSION)),
  http.get(api(`portal/files/${FILE_ID}`), () => ok(FILE)),
);
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetSession();
  localStorage.clear();
});
afterAll(() => server.close());

/** Newest first, as the API pages it. */
function serve(items: PortalMessage[], { status = 'OPEN', unread = 1 } = {}) {
  const state = { items, unread, reads: 0, sent: [] as unknown[] };
  server.use(
    http.get(api('portal/messages/unread-count'), () => ok({ count: state.unread })),
    http.get(conversationUrl, () =>
      ok({ thread: { id: THREAD, status }, items: state.items, nextCursor: null }),
    ),
    http.post(`${conversationUrl}/read`, () => {
      state.reads += 1;
      state.unread = 0;
      state.items = state.items.map((m) =>
        m.side === 'OFFICE' ? { ...m, readAt: '2026-12-20T10:00:00.000Z' } : m,
      );
      return ok({ count: 1 });
    }),
  );
  return state;
}

describe('portal messages (D-280)', () => {
  it('should show the conversation oldest first, mark the office reply read and clear the badge', async () => {
    const state = serve([OFFICE_REPLY, message({})]);
    await renderApp(`/files/${FILE_ID}?tab=messages`, 'en');

    // The first test pays the lazy file page's first load: seconds on a busy CI runner.
    const list = await screen.findByTestId('message-list', {}, { timeout: 20_000 });
    await waitFor(() =>
      expect(list.textContent?.indexOf('Hello')).toBeLessThan(
        list.textContent?.indexOf('Sunday') ?? 0,
      ),
    );
    expect(screen.getByTestId(`message-${M2}`).textContent).toContain('Sami Khalil');
    expect(screen.getByTestId(`message-${M1}`).textContent).toContain('Read');
    await waitFor(() => expect(state.reads).toBe(1));
    await waitFor(() => expect(screen.queryByTestId('nav-unread')).toBeNull());
  });

  it('should show the unread count on the Files section', async () => {
    serve([], { unread: 3 });
    await renderApp('/files/' + FILE_ID, 'en');
    expect((await screen.findByTestId('nav-unread')).textContent).toContain('3');
  });

  it('should send at once, and offer a retry when the send fails', async () => {
    const state = serve([message({})], { unread: 0 });
    let refuse = true;
    server.use(
      http.post(conversationUrl, async ({ request }) => {
        const { body } = (await request.json()) as { body: string };
        state.sent.push(body);
        if (refuse) return fail(503, 'SYS-002');
        const sent = message({ id: M3, body, createdAt: '2026-12-20T11:00:00.000Z', readAt: null });
        state.items = [sent, ...state.items];
        return ok(sent, 201);
      }),
    );
    await renderApp(`/files/${FILE_ID}?tab=messages`, 'en');

    fireEvent.change(await screen.findByTestId('message-input'), {
      target: { value: 'Here is the receipt' },
    });
    fireEvent.click(screen.getByTestId('message-send'));
    expect(screen.getByTestId('message-list').textContent).toContain('Here is the receipt');
    const retry = await screen.findByTestId('message-retry-outgoing-1');
    refuse = false;
    fireEvent.click(retry);
    expect(await screen.findByTestId(`message-${M3}`)).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('message-retry-outgoing-1')).toBeNull());
    expect(state.sent).toEqual(['Here is the receipt', 'Here is the receipt']);
  });

  it('should only show a closed conversation, in Arabic and accessible', async () => {
    serve([message({})], { status: 'CLOSED', unread: 0 });
    await renderApp(`/files/${FILE_ID}?tab=messages`, 'ar');

    expect(await screen.findByTestId('messages-closed')).toBeTruthy();
    expect(screen.queryByTestId('message-composer')).toBeNull();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByTestId('tab-messages').textContent).toBe('الرسائل');
    await expectAccessible();
  });

  it('should say there is nothing yet before the first message', async () => {
    serve([], { unread: 0 });
    server.use(http.get(conversationUrl, () => ok({ thread: null, items: [], nextCursor: null })));
    await renderApp(`/files/${FILE_ID}?tab=messages`, 'en');
    expect((await screen.findByTestId('message-list')).textContent).toContain('No messages yet');
    expect(screen.getByTestId('message-composer')).toBeTruthy();
  });
});
