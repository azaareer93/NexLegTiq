import type { PortalMessage, PortalThreadSummary } from '@nexlegtiq/shared-contracts';
import type { Locale } from '@nexlegtiq/shared-types';
import { NexProvider } from '@nexlegtiq/shared-ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ClientMessagesTab } from './ClientMessagesTab';
import { FileTabLabel } from './FileTabLabel';
import { api, http, ok, server, setupTestServer, signedIn } from '../../../test/render-app';

setupTestServer();

const FILE = '01920000-0000-7000-8000-0000000001f1';
const T1 = '01920000-0000-7000-8000-0000000006a1';
const T2 = '01920000-0000-7000-8000-0000000006a2';
const M1 = '01920000-0000-7000-8000-0000000006b1';
const M2 = '01920000-0000-7000-8000-0000000006b2';
const M3 = '01920000-0000-7000-8000-0000000006b3';
const CLIENT = '01920000-0000-7000-8000-0000000006c1';
const AT = '2026-12-20T09:30:00.000Z';

const thread = (over: Partial<PortalThreadSummary>): PortalThreadSummary => ({
  id: T1,
  clientId: CLIENT,
  clientName: 'Rana Haddad',
  accountName: 'Rana Haddad',
  status: 'OPEN',
  lastMessageAt: '2026-12-20T09:00:00.000Z',
  unreadCount: 1,
  closedAt: null,
  ...over,
});
const message = (over: Partial<PortalMessage>): PortalMessage => ({
  id: M1,
  body: 'Is there news about the hearing?',
  side: 'CLIENT',
  senderName: 'Rana Haddad',
  createdAt: '2026-12-20T09:00:00.000Z',
  readAt: null,
  ...over,
});

const threadsUrl = api(`cases/${FILE}/portal-threads`);

function serve(threads: PortalThreadSummary[], items: Record<string, PortalMessage[]>) {
  const state = { threads, items, reads: [] as string[], sent: [] as string[] };
  server.use(
    http.get(threadsUrl, () => ok(state.threads)),
    http.get(`${threadsUrl}/:threadId/messages`, ({ params }) => {
      const id = String(params['threadId']);
      return ok({
        thread: state.threads.find((t) => t.id === id),
        items: state.items[id] ?? [],
        nextCursor: null,
      });
    }),
    http.post(`${threadsUrl}/:threadId/read`, ({ params }) => {
      const id = String(params['threadId']);
      state.reads.push(id);
      state.threads = state.threads.map((t) => (t.id === id ? { ...t, unreadCount: 0 } : t));
      state.items[id] = (state.items[id] ?? []).map((m) => ({
        ...m,
        readAt: '2026-12-20T10:00:00.000Z',
      }));
      return ok({ count: 1 });
    }),
    http.post(`${threadsUrl}/:threadId/messages`, async ({ params, request }) => {
      const id = String(params['threadId']);
      const { body } = (await request.json()) as { body: string };
      state.sent.push(body);
      const sent = message({
        id: M3,
        body,
        side: 'OFFICE',
        senderName: 'Layla Haddad',
        createdAt: '2026-12-20T11:00:00.000Z',
      });
      state.items[id] = [sent, ...(state.items[id] ?? [])];
      return ok(sent, 201);
    }),
  );
  return state;
}

function renderTab(node: React.ReactNode, locale: Locale = 'en') {
  signedIn();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NexProvider userLocale={locale}>{node}</NexProvider>
    </QueryClientProvider>,
  );
}

describe('ClientMessagesTab (D-280)', () => {
  it('should open the latest conversation, mark it read and switch to another client', async () => {
    const state = serve(
      [
        thread({}),
        thread({ id: T2, clientName: 'Acme Ltd', accountName: 'Omar Saleh', unreadCount: 0 }),
      ],
      { [T1]: [message({})], [T2]: [message({ id: M2, body: 'Contract question', readAt: AT })] },
    );
    renderTab(<ClientMessagesTab fileId={FILE} archived={false} />);

    expect(await screen.findByTestId(`message-${M1}`)).toBeTruthy();
    await waitFor(() => expect(state.reads).toEqual([T1]));
    expect(screen.getByTestId('portal-threads').textContent).toContain('Omar Saleh');
    fireEvent.click(screen.getByText('Acme Ltd'));
    expect(await screen.findByTestId(`message-${M2}`)).toBeTruthy();
    expect(state.reads).toEqual([T1]);
  });

  it('should reply at once and show the sent reply', async () => {
    const state = serve([thread({ unreadCount: 0 })], { [T1]: [message({ readAt: AT })] });
    renderTab(<ClientMessagesTab fileId={FILE} archived={false} />);

    fireEvent.change(await screen.findByTestId('message-input'), {
      target: { value: 'On Sunday at nine.' },
    });
    fireEvent.click(screen.getByTestId('message-send'));
    expect(screen.getByTestId('message-list').textContent).toContain('On Sunday at nine.');
    expect(await screen.findByTestId(`message-${M3}`)).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('message-outgoing-1')).toBeNull());
    expect(state.sent).toEqual(['On Sunday at nine.']);
  });

  it('should only show a closed conversation, and offer no reply on an archived file', async () => {
    serve([thread({ status: 'CLOSED', unreadCount: 0, closedAt: AT })], {
      [T1]: [message({ readAt: AT })],
    });
    renderTab(<ClientMessagesTab fileId={FILE} archived />);
    expect(await screen.findByTestId('messages-closed')).toBeTruthy();
    expect(screen.queryByTestId('message-composer')).toBeNull();
  });

  it('should say no client has written yet, in Arabic', async () => {
    serve([], {});
    renderTab(<ClientMessagesTab fileId={FILE} archived={false} />, 'ar');
    expect(await screen.findByText('لم يكتب أي موكل في هذا الملف بعد')).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
  });
});

describe('FileTabLabel', () => {
  it('should count the unread client messages of every conversation', async () => {
    serve([thread({ unreadCount: 2 }), thread({ id: T2, unreadCount: 1 })], {});
    renderTab(
      <>
        <FileTabLabel fileId={FILE} tab="messages" />
        <FileTabLabel fileId={FILE} tab="notes" />
      </>,
    );
    expect((await screen.findByTestId('tab-messages-unread')).textContent).toContain('3');
    expect(screen.getByTestId('tab-notes').textContent).toBe('Notes');
  });
});
