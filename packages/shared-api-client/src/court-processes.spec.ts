import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { adminCourtProcessesApi, courtProcessesApi, fileProcessApi } from './court-processes.js';

const ORIGIN = 'http://api.test';
const url = (path: string) => `${ORIGIN}/api/v1/${path}`;
const meta = { timestamp: '2026-12-06T10:00:00.000Z', requestId: 'req-12345678' };
const ID = '01920000-0000-7000-8000-000000000001';
const FILE = '01920000-0000-7000-8000-000000000002';
const STEP = '01920000-0000-7000-8000-000000000003';

const step = {
  id: STEP,
  nameAr: 'تقديم اللائحة',
  nameEn: 'File the claim',
  description: null,
  typicalDurationDays: 7,
};
const process = {
  id: ID,
  isPlatform: true,
  jurisdiction: 'PALESTINE',
  courtType: 'FIRST_INSTANCE',
  fileType: null,
  nameAr: 'دعوى حقوقية',
  nameEn: 'Civil claim',
  isActive: true,
  steps: [step],
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const tracker = {
  id: ID,
  processId: ID,
  courtType: 'FIRST_INSTANCE',
  nameAr: 'دعوى حقوقية',
  nameEn: 'Civil claim',
  startedOn: '2026-12-01',
  currentStepId: STEP,
  steps: [
    {
      ...step,
      completedOn: null,
      completedBy: null,
      note: null,
      expectedOn: '2026-12-08',
      isCurrent: true,
      isOverdue: false,
    },
  ],
  updatedAt: '2026-12-01T10:00:00.000Z',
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
    (data: unknown) =>
    async ({ request }: { request: Request }) => {
      const hasBody = request.method !== 'GET' && request.method !== 'DELETE';
      const body = hasBody ? JSON.stringify(await request.json().catch(() => null)) : '';
      const target = new URL(request.url);
      calls.push(`${request.method} ${target.pathname.slice(8)}${target.search}${body}`);
      return data === undefined
        ? new HttpResponse(null, { status: 204 })
        : HttpResponse.json({ success: true, data, meta });
    };
  return { calls, answer };
}

describe('courtProcessesApi', () => {
  it('should list, copy, update and delete library processes', async () => {
    const { calls, answer } = recorder();
    server.use(
      http.get(url('court-processes'), answer([process])),
      http.post(url(`court-processes/${ID}/copy`), answer({ ...process, isPlatform: false })),
      http.patch(url(`court-processes/${ID}`), answer(process)),
      http.delete(url(`court-processes/${ID}`), answer(undefined)),
    );
    const api = courtProcessesApi(client());

    await expect(api.list({ courtType: 'FIRST_INSTANCE' })).resolves.toEqual([process]);
    await expect(api.copy(ID)).resolves.toMatchObject({ isPlatform: false });
    await api.update(ID, { nameEn: 'Civil' });
    await api.remove(ID);

    expect(calls).toEqual([
      'GET court-processes?courtType=FIRST_INSTANCE',
      `POST court-processes/${ID}/copynull`,
      `PATCH court-processes/${ID}{"nameEn":"Civil"}`,
      `DELETE court-processes/${ID}`,
    ]);
  });
});

describe('fileProcessApi', () => {
  it('should read, start, complete and undo the file tracker', async () => {
    const { calls, answer } = recorder();
    const stepPath = `cases/${FILE}/process/steps/${STEP}/complete`;
    server.use(
      http.get(url(`cases/${FILE}/process`), answer({ tracker: null, suggestions: [process] })),
      http.put(url(`cases/${FILE}/process`), answer(tracker)),
      http.post(url(stepPath), answer(tracker)),
      http.delete(url(stepPath), answer(tracker)),
    );
    const api = fileProcessApi(client());

    await expect(api.get(FILE)).resolves.toEqual({ tracker: null, suggestions: [process] });
    await expect(api.start(FILE, { processId: ID })).resolves.toEqual(tracker);
    await api.complete(FILE, STEP, { completedOn: '2026-12-02' });
    await api.undo(FILE, STEP);

    expect(calls).toEqual([
      `GET cases/${FILE}/process`,
      `PUT cases/${FILE}/process{"processId":"${ID}"}`,
      `POST ${stepPath}{"completedOn":"2026-12-02"}`,
      `DELETE ${stepPath}`,
    ]);
  });
});

describe('adminCourtProcessesApi', () => {
  it('should list, create and update platform processes', async () => {
    const { calls, answer } = recorder();
    server.use(
      http.get(url('admin/court-processes'), answer([process])),
      http.post(url('admin/court-processes'), answer(process)),
      http.patch(url(`admin/court-processes/${ID}`), answer(process)),
    );
    const api = adminCourtProcessesApi(
      createApiClient({
        baseURL: ORIGIN,
        realm: 'admin',
        getToken: () => 'admin-access',
        setToken: () => undefined,
        onAuthFailure: vi.fn(),
      }),
    );

    await expect(api.list({ jurisdiction: 'PALESTINE' })).resolves.toEqual([process]);
    await api.create({
      jurisdiction: 'PALESTINE',
      courtType: 'FIRST_INSTANCE',
      nameAr: 'أ',
      nameEn: 'A',
      steps: [{ nameAr: 'أ', nameEn: 'A', typicalDurationDays: 1 }],
    });
    await api.update(ID, { isActive: false });

    expect(calls[0]).toBe('GET admin/court-processes?jurisdiction=PALESTINE');
    expect(calls[1]).toMatch(/^POST admin\/court-processes\{"jurisdiction":"PALESTINE"/);
    expect(calls[2]).toBe(`PATCH admin/court-processes/${ID}{"isActive":false}`);
  });
});
