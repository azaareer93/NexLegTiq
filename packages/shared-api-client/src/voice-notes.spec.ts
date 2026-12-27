import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { createApiClient } from './api-client.js';
import { voiceNotesApi } from './voice-notes.js';

const ORIGIN = 'http://api.test';
const FILE = '01920000-0000-7000-8000-0000000001f1';
const meta = { timestamp: '2026-12-23T10:00:00.000Z', requestId: 'req-12345678' };
const ok = (data: unknown) => HttpResponse.json({ success: true, data, meta });
const NOTE = {
  id: '01920000-0000-7000-8000-0000000009a1',
  filename: 'note.webm',
  mimeType: 'audio/webm',
  sizeBytes: 4,
  durationSeconds: 42,
  status: 'SCANNING',
  isConfidential: true,
  transcriptStatus: 'NONE',
  author: { id: '01920000-0000-7000-8000-0000000000c1', fullName: 'ليلى' },
  canDelete: true,
  canRetry: false,
  transcriptErrorCode: null,
  canTranscribe: false,
  createdAt: '2026-12-23T09:00:00.000Z',
};
const url = `${ORIGIN}/api/v1/cases/${FILE}/voice-notes`;

const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const api = voiceNotesApi(
  createApiClient({
    baseURL: ORIGIN,
    realm: 'office',
    getToken: () => 'access-1',
    setToken: () => undefined,
    onAuthFailure: () => undefined,
  }),
  FILE,
);

describe('voiceNotesApi (D-291)', () => {
  it('should list, link, retry and delete', async () => {
    const link = { downloadUrl: 'https://files.test/x', expiresIn: 900 };
    const deleted = vi.fn();
    server.use(
      http.get(url, () => ok([NOTE])),
      http.get(`${url}/${NOTE.id}/download`, () => ok(link)),
      http.post(`${url}/${NOTE.id}/retry`, () => ok(NOTE)),
      http.delete(`${url}/${NOTE.id}`, () => {
        deleted();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await expect(api.list()).resolves.toEqual([NOTE]);
    await expect(api.downloadLink(NOTE.id)).resolves.toEqual(link);
    await expect(api.retry(NOTE.id)).resolves.toMatchObject({ status: 'SCANNING' });
    await api.remove(NOTE.id);
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it('should ask for, read and correct a transcript (D-298)', async () => {
    const transcript = {
      voiceNoteId: NOTE.id,
      status: 'DONE',
      text: 'الجلسة يوم الأحد',
      language: 'ar-PS',
      seconds: 42,
      errorCode: null,
      transcribedAt: '2026-12-27T09:00:00.000Z',
      editedAt: null,
      editedBy: null,
      canEdit: true,
    };
    const bodies: unknown[] = [];
    server.use(
      http.post(`${url}/${NOTE.id}/transcript`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(
          { success: true, data: { jobId: NOTE.id, status: 'QUEUED' }, meta },
          { status: 202 },
        );
      }),
      http.get(`${url}/${NOTE.id}/transcript`, () => ok(transcript)),
      http.patch(`${url}/${NOTE.id}/transcript`, async ({ request }) => {
        bodies.push(await request.json());
        return ok({ ...transcript, text: 'الجلسة يوم الاثنين' });
      }),
    );
    await expect(api.transcribe(NOTE.id, 'AR')).resolves.toEqual({
      jobId: NOTE.id,
      status: 'QUEUED',
    });
    await expect(api.transcript(NOTE.id)).resolves.toEqual(transcript);
    await expect(api.updateTranscript(NOTE.id, 'الجلسة يوم الاثنين')).resolves.toMatchObject({
      text: 'الجلسة يوم الاثنين',
    });
    expect(bodies).toEqual([{ language: 'AR' }, { text: 'الجلسة يوم الاثنين' }]);
  });

  it('should send the text fields before the audio, and leave out an unknown duration', async () => {
    const sent: string[][] = [];
    server.use(
      http.post(url, async ({ request }) => {
        const names = (await request.text()).matchAll(/ name="(\w+)"/g);
        sent.push([...names].map((m) => m[1] ?? ''));
        return ok(NOTE);
      }),
    );
    const input = { file: new Blob(['x']), filename: 'note.webm', isConfidential: true };
    await api.upload({ ...input, durationSeconds: 42 });
    await api.upload({ ...input, durationSeconds: null }, () => undefined);
    expect(sent).toEqual([
      ['isConfidential', 'durationSeconds', 'file'],
      ['isConfidential', 'file'],
    ]);
  });
});
