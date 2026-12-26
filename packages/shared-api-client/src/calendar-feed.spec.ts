import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { calendarFeedApi } from './calendar-feed.js';

const ORIGIN = 'http://api.test';
const URL = `${ORIGIN}/api/v1/users/me/calendar-feed`;
const meta = { timestamp: '2026-12-21T10:00:00.000Z', requestId: 'req-12345678' };
const ok = (data: unknown, status = 200) =>
  HttpResponse.json({ success: true, data, meta }, { status });
const FEED = {
  active: true,
  includeTasks: true,
  includeClientNames: false,
  createdAt: '2026-12-21T10:00:00.000Z',
  lastFetchedAt: null,
};
const PATH = `/api/v1/ics/${'a'.repeat(43)}.ics`;

const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const api = () =>
  calendarFeedApi(
    createApiClient({
      baseURL: ORIGIN,
      realm: 'office',
      getToken: () => 'access-1',
      setToken: () => undefined,
      onAuthFailure: () => undefined,
    }),
  );

describe('calendarFeedApi', () => {
  it('should read, issue, change and revoke the feed', async () => {
    const seen: { method: string; body: unknown }[] = [];
    const record = async (request: Request) => {
      const text = await request.text();
      seen.push({ method: request.method, body: text ? JSON.parse(text) : null });
    };
    server.use(
      http.get(URL, () => ok(FEED)),
      http.post(URL, async ({ request }) => {
        await record(request);
        return ok({ ...FEED, path: PATH }, 201);
      }),
      http.patch(URL, async ({ request }) => {
        await record(request);
        return ok({ ...FEED, includeTasks: false });
      }),
      http.delete(URL, async ({ request }) => {
        await record(request);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await expect(api().get()).resolves.toEqual(FEED);
    await expect(api().issue()).resolves.toEqual({ ...FEED, path: PATH });
    await expect(api().update({ includeTasks: false })).resolves.toMatchObject({
      includeTasks: false,
    });
    await expect(api().revoke()).resolves.toBeUndefined();
    expect(seen).toEqual([
      { method: 'POST', body: {} },
      { method: 'PATCH', body: { includeTasks: false } },
      { method: 'DELETE', body: null },
    ]);
  });
});
