import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { portalMessagesApi, portalThreadsApi } from './portal-messages.js';

const ORIGIN = 'http://api.test';
const url = (path: string) => `${ORIGIN}/api/v1/${path}`;
const meta = { timestamp: '2026-12-22T10:00:00.000Z', requestId: 'req-12345678' };
const FILE = '01920000-0000-7000-8000-000000000001';
const THREAD = '01920000-0000-7000-8000-000000000002';
const MSG = '01920000-0000-7000-8000-000000000003';
const CLIENT = '01920000-0000-7000-8000-000000000004';

const message = {
  id: MSG,
  body: 'Hello',
  side: 'CLIENT',
  senderName: 'Sami',
  createdAt: '2026-12-22T09:00:00.000Z',
  readAt: null,
};
const summary = {
  id: THREAD,
  clientId: CLIENT,
  clientName: 'Sami Nasser',
  accountName: 'Sami Nasser',
  status: 'OPEN',
  lastMessageAt: '2026-12-22T09:00:00.000Z',
  unreadCount: 1,
  closedAt: null,
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = (realm: 'office' | 'portal') =>
  createApiClient({
    baseURL: ORIGIN,
    realm,
    getToken: () => 'access',
    setToken: () => undefined,
    onAuthFailure: vi.fn(),
  });

function recorder() {
  const calls: string[] = [];
  const answer =
    (data: unknown, status = 200) =>
    async ({ request }: { request: Request }) => {
      const body =
        request.method === 'POST' ? JSON.stringify(await request.json().catch(() => null)) : '';
      const target = new URL(request.url);
      calls.push(`${request.method} ${target.pathname.slice(8)}${target.search}${body}`);
      return HttpResponse.json({ success: true, data, meta }, { status });
    };
  return { calls, answer };
}

describe('portalMessagesApi', () => {
  it('should read pages, send, mark read and count unread messages', async () => {
    const { calls, answer } = recorder();
    const base = `portal/files/${FILE}/messages`;
    const conversation = {
      thread: { id: THREAD, status: 'OPEN' },
      items: [message],
      nextCursor: MSG,
    };
    server.use(
      http.get(url(base), answer(conversation)),
      http.post(url(base), answer(message, 201)),
      http.post(url(`${base}/read`), answer({ count: 2 })),
      http.get(url('portal/messages/unread-count'), answer({ count: 3 })),
    );
    const api = portalMessagesApi(client('portal'));

    await expect(api.conversation(FILE)).resolves.toEqual(conversation);
    await api.conversation(FILE, MSG);
    await expect(api.send(FILE, 'Hello')).resolves.toEqual(message);
    await expect(api.markRead(FILE)).resolves.toEqual({ count: 2 });
    await expect(api.unreadCount()).resolves.toEqual({ count: 3 });

    expect(calls).toEqual([
      `GET ${base}`,
      `GET ${base}?cursor=${MSG}`,
      `POST ${base}{"body":"Hello"}`,
      `POST ${base}/readnull`,
      'GET portal/messages/unread-count',
    ]);
  });
});

describe('portalThreadsApi', () => {
  it('should list threads, read a conversation, reply and mark it read', async () => {
    const { calls, answer } = recorder();
    const threads = `cases/${FILE}/portal-threads`;
    const one = `${threads}/${THREAD}`;
    const conversation = { thread: summary, items: [message], nextCursor: null };
    server.use(
      http.get(url(threads), answer([summary])),
      http.get(url(`${one}/messages`), answer(conversation)),
      http.post(url(`${one}/messages`), answer({ ...message, side: 'OFFICE' }, 201)),
      http.post(url(`${one}/read`), answer({ count: 1 })),
    );
    const api = portalThreadsApi(client('office'));

    await expect(api.threads(FILE)).resolves.toEqual([summary]);
    await expect(api.conversation(FILE, THREAD, MSG)).resolves.toEqual(conversation);
    await expect(api.send(FILE, THREAD, 'Hi')).resolves.toMatchObject({ side: 'OFFICE' });
    await expect(api.markRead(FILE, THREAD)).resolves.toEqual({ count: 1 });

    expect(calls).toEqual([
      `GET ${threads}`,
      `GET ${one}/messages?cursor=${MSG}`,
      `POST ${one}/messages{"body":"Hi"}`,
      `POST ${one}/readnull`,
    ]);
  });
});
