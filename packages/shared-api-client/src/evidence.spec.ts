import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { evidenceApi } from './evidence.js';

const ORIGIN = 'http://api.test';
const url = (path: string) => `${ORIGIN}/api/v1/${path}`;
const meta = { timestamp: '2026-12-22T10:00:00.000Z', requestId: 'req-12345678' };
const FILE = '01920000-0000-7000-8000-000000000001';
const CLAIM = '01920000-0000-7000-8000-000000000002';
const SUGGESTION = '01920000-0000-7000-8000-000000000003';
const JOB = '01920000-0000-7000-8000-000000000004';
const DOC = '01920000-0000-7000-8000-000000000005';

const claim = {
  id: CLAIM,
  fileId: FILE,
  kind: 'CLAIM',
  text: 'The tenant did not pay rent',
  createdAt: '2026-12-22T09:00:00.000Z',
  updatedAt: '2026-12-22T09:00:00.000Z',
};
const suggestion = {
  id: SUGGESTION,
  claimId: CLAIM,
  kind: 'SUPPORT',
  document: { id: DOC, name: 'Lease.pdf', versionNumber: 1 },
  excerpt: 'rent is due on the first day',
  strength: 'STRONG',
  rationale: 'The lease sets the due date.',
  status: 'PROPOSED',
  language: 'EN',
  model: 'test-model',
  decidedById: null,
  decidedAt: null,
  createdAt: '2026-12-22T09:30:00.000Z',
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = () =>
  createApiClient({
    baseURL: ORIGIN,
    realm: 'office',
    getToken: () => 'access',
    setToken: () => undefined,
    onAuthFailure: vi.fn(),
  });

function recorder() {
  const calls: string[] = [];
  const answer =
    (data: unknown, status = 200) =>
    async ({ request }: { request: Request }) => {
      const hasBody = request.method !== 'GET' && request.method !== 'DELETE';
      const body = hasBody ? JSON.stringify(await request.json()) : '';
      calls.push(`${request.method} ${new URL(request.url).pathname.slice(8)}${body}`);
      return data === undefined
        ? new HttpResponse(null, { status: 204 })
        : HttpResponse.json({ success: true, data, meta }, { status });
    };
  return { calls, answer };
}

describe('evidenceApi', () => {
  it('should list, add, update and delete claims', async () => {
    const { calls, answer } = recorder();
    const one = `cases/${FILE}/claims/${CLAIM}`;
    server.use(
      http.get(url(`cases/${FILE}/claims`), answer([claim])),
      http.post(url(`cases/${FILE}/claims`), answer(claim, 201)),
      http.patch(url(one), answer({ ...claim, kind: 'DEFENSE' })),
      http.delete(url(one), answer(undefined)),
    );
    const api = evidenceApi(client());

    await expect(api.claims(FILE)).resolves.toEqual([claim]);
    await expect(api.addClaim(FILE, { kind: 'CLAIM', text: claim.text })).resolves.toEqual(claim);
    await expect(api.updateClaim(FILE, CLAIM, { kind: 'DEFENSE' })).resolves.toMatchObject({
      kind: 'DEFENSE',
    });
    await api.removeClaim(FILE, CLAIM);

    expect(calls).toEqual([
      `GET cases/${FILE}/claims`,
      `POST cases/${FILE}/claims{"kind":"CLAIM","text":"${claim.text}"}`,
      `PATCH ${one}{"kind":"DEFENSE"}`,
      `DELETE ${one}`,
    ]);
  });

  it('should request, list and decide evidence suggestions', async () => {
    const { calls, answer } = recorder();
    const base = `cases/${FILE}/evidence-suggestions`;
    server.use(
      http.post(url(base), answer({ jobId: JOB, status: 'QUEUED' }, 202)),
      http.get(url(base), answer([suggestion])),
      http.patch(url(`${base}/${SUGGESTION}`), answer({ ...suggestion, status: 'ACCEPTED' })),
    );
    const api = evidenceApi(client());

    await expect(api.suggest(FILE, { language: 'EN' })).resolves.toEqual({
      jobId: JOB,
      status: 'QUEUED',
    });
    await expect(api.suggestions(FILE)).resolves.toEqual([suggestion]);
    await expect(api.decide(FILE, SUGGESTION, { status: 'ACCEPTED' })).resolves.toMatchObject({
      status: 'ACCEPTED',
    });

    expect(calls).toEqual([
      `POST ${base}{"language":"EN"}`,
      `GET ${base}`,
      `PATCH ${base}/${SUGGESTION}{"status":"ACCEPTED"}`,
    ]);
  });
});
