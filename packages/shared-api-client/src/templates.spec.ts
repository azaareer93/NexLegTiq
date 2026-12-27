import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { adminTemplatesApi, generatedDocumentsApi, templatesApi } from './templates.js';

const ORIGIN = 'http://api.test';
const url = (path: string) => `${ORIGIN}/api/v1/${path}`;
const meta = { timestamp: '2026-12-21T10:00:00.000Z', requestId: 'req-12345678' };
const pagination = { page: 1, limit: 50, total: 1, totalPages: 1, hasMore: false };
const ID = '01920000-0000-7000-8000-000000000001';
const FILE = '01920000-0000-7000-8000-000000000002';
const JOB = '01920000-0000-7000-8000-000000000003';

const summary = {
  id: ID,
  nameAr: 'إنذار عدلي',
  nameEn: 'Legal notice',
  category: 'LEGAL_NOTICE',
  language: 'AR',
  country: null,
  isPlatform: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const template = { ...summary, body: '<p>{{client.fullName}}</p>' };
const job = {
  id: JOB,
  fileId: FILE,
  templateId: ID,
  templateName: 'إنذار عدلي',
  format: 'PDF',
  status: 'QUEUED',
  documentId: null,
  errorCode: null,
  missingFields: [],
  createdAt: '2026-12-21T10:00:00.000Z',
  completedAt: null,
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
    (data: unknown, paged = false) =>
    async ({ request }: { request: Request }) => {
      const hasBody = request.method !== 'GET' && request.method !== 'DELETE';
      const body = hasBody ? JSON.stringify(await request.json().catch(() => null)) : '';
      const target = new URL(request.url);
      calls.push(`${request.method} ${target.pathname.slice(8)}${target.search}${body}`);
      if (data === undefined) return new HttpResponse(null, { status: 204 });
      return HttpResponse.json({
        success: true,
        data,
        meta: paged ? { ...meta, pagination } : meta,
      });
    };
  return { calls, answer };
}

describe('templatesApi', () => {
  it('should list, read, create, duplicate, update and delete office templates', async () => {
    const { calls, answer } = recorder();
    server.use(
      http.get(url('templates'), answer([summary], true)),
      http.get(url(`templates/${ID}`), answer(template)),
      http.post(url('templates'), answer({ ...template, isPlatform: false })),
      http.post(url(`templates/${ID}/duplicate`), answer({ ...template, isPlatform: false })),
      http.patch(url(`templates/${ID}`), answer(template)),
      http.delete(url(`templates/${ID}`), answer(undefined)),
    );
    const api = templatesApi(client());

    await expect(api.list({ source: 'PLATFORM' })).resolves.toEqual({
      items: [summary],
      pagination,
    });
    await expect(api.get(ID)).resolves.toEqual(template);
    await api.create({ nameAr: 'إنذار', category: 'OTHER', language: 'AR', body: '<p>x</p>' });
    await expect(api.duplicate(ID)).resolves.toMatchObject({ isPlatform: false });
    await api.update(ID, { nameEn: null });
    await api.remove(ID);

    expect(calls).toEqual([
      'GET templates?source=PLATFORM',
      `GET templates/${ID}`,
      'POST templates{"nameAr":"إنذار","category":"OTHER","language":"AR","body":"<p>x</p>"}',
      `POST templates/${ID}/duplicate{}`,
      `PATCH templates/${ID}{"nameEn":null}`,
      `DELETE templates/${ID}`,
    ]);
  });
});

describe('adminTemplatesApi', () => {
  it('should manage platform templates under admin/templates', async () => {
    const { calls, answer } = recorder();
    server.use(
      http.get(url('admin/templates'), answer([summary], true)),
      http.patch(url(`admin/templates/${ID}`), answer(template)),
    );
    const api = adminTemplatesApi(client());

    await api.list({ language: 'AR' });
    await api.update(ID, { category: 'NDA' });

    expect(calls).toEqual([
      'GET admin/templates?language=AR',
      `PATCH admin/templates/${ID}{"category":"NDA"}`,
    ]);
  });
});

describe('generatedDocumentsApi', () => {
  it('should preview, queue and poll a generation', async () => {
    const { calls, answer } = recorder();
    const base = `cases/${FILE}/generated-documents`;
    const preview = { html: '<p>x</p>', fields: ['today'], missingFields: [] };
    server.use(
      http.post(url(`${base}/preview`), answer(preview)),
      http.post(url(base), answer(job)),
      http.get(url(`${base}/${JOB}`), answer({ ...job, status: 'READY', documentId: ID })),
    );
    const api = generatedDocumentsApi(client());

    await expect(api.preview(FILE, { templateId: ID, overrides: {} })).resolves.toEqual(preview);
    await expect(
      api.generate(FILE, { templateId: ID, overrides: {}, format: 'PDF' }),
    ).resolves.toEqual(job);
    await expect(api.get(FILE, JOB)).resolves.toMatchObject({ status: 'READY', documentId: ID });

    expect(calls).toEqual([
      `POST ${base}/preview{"templateId":"${ID}","overrides":{}}`,
      `POST ${base}{"templateId":"${ID}","overrides":{},"format":"PDF"}`,
      `GET ${base}/${JOB}`,
    ]);
  });
});
