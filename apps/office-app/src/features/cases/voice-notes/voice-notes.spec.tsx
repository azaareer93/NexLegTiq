import type { VoiceNote } from '@nexlegtiq/shared-contracts';
import { permissionsFor } from '@nexlegtiq/shared-types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse } from 'msw';

import { CASE_FILE } from '../../../test/case-file';
import { FakeRecorder, fakeMicrophone, noMicrophone } from '../../../test/fake-recorder';
import {
  api,
  fail,
  http,
  ok,
  renderApp,
  server,
  setupTestServer,
  setViewport,
  signedIn,
  USER,
} from '../../../test/render-app';

setupTestServer();

const COLD = 20_000;
const SLOW = 60_000;
const ID = CASE_FILE.id;
const PATH = `cases/${ID}/voice-notes`;

const voice = (n: number, extra: Partial<VoiceNote> = {}): VoiceNote => ({
  id: `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  filename: `note-${n}.webm`,
  mimeType: 'audio/webm',
  sizeBytes: 2048,
  durationSeconds: 65,
  status: 'READY',
  isConfidential: false,
  transcriptStatus: 'NONE',
  author: { id: USER.id, fullName: 'Layla Haddad' },
  canDelete: true,
  canRetry: false,
  transcriptErrorCode: null,
  canTranscribe: false,
  createdAt: '2026-12-22T07:00:00.000Z',
  ...extra,
});

function serve(notes: VoiceNote[], file: Partial<typeof CASE_FILE> = {}) {
  const calls: string[] = [];
  const link = { expiresIn: 900 };
  server.use(
    http.get(api(`cases/${ID}`), () => ok({ ...CASE_FILE, ...file })),
    http.get(api(`cases/${ID}/notes`), () => ok([])),
    http.get(api(PATH), () => ok(notes)),
    http.get(api('ai/summaries'), () => ok([])),
    http.post(api(PATH), async ({ request }) => {
      calls.push(await request.text());
      return ok(voice(9, { status: 'SCANNING' }), 202);
    }),
    http.get(api(`${PATH}/:id/download`), () => {
      calls.push('link');
      return ok({ ...link, downloadUrl: `https://files.test/audio-${calls.length}` });
    }),
    http.post(api(`${PATH}/:id/retry`), ({ params }) => {
      calls.push(`retry ${String(params['id'])}`);
      return ok(voice(1, { status: 'SCANNING' }), 202);
    }),
    http.delete(api(`${PATH}/:id`), ({ params }) => {
      calls.push(`delete ${String(params['id'])}`);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

async function open(locale: 'en' | 'ar' = 'en') {
  setViewport(1280);
  signedIn({
    id: USER.id,
    role: 'OFFICE_MANAGER',
    uiLanguage: locale === 'ar' ? 'AR' : 'EN',
    permissions: [...permissionsFor('OFFICE_MANAGER')],
  });
  const { router } = renderApp(`/cases/${ID}?tab=notes`, locale);
  return { router, section: await screen.findByTestId('voice-notes', {}, { timeout: COLD }) };
}
const click = async (testId: string) => fireEvent.click(await screen.findByTestId(testId));

describe('Voice notes (MVP-195, D-291)', () => {
  const { createObjectURL, revokeObjectURL } = URL;
  beforeEach(() => {
    vi.stubGlobal('MediaError', { MEDIA_ERR_NETWORK: 2 });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    noMicrophone();
  });

  it(
    'should record, keep the recording when the upload fails, and save it as confidential',
    async () => {
      fakeMicrophone();
      const calls = serve([]);
      const { router } = await open();
      expect(await screen.findByText('No voice notes on this case yet.')).toBeTruthy();
      await click('voice-record');
      expect((await screen.findByTestId('voice-timer')).textContent).toMatch(/^0:0\d \/ 15:00$/);

      // Leaving the case asks first: this audio exists nowhere else.
      void router.navigate('/cases');
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stay on this page' }));
      expect(router.state.location.pathname).toBe(`/cases/${ID}`);

      await click('voice-stop');
      await click('voice-confidential');
      server.use(http.post(api(PATH), () => fail(503, 'STO-001'), { once: true }));
      await click('voice-save');
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.getByTestId('voice-preview').getAttribute('src')).toBe('blob:preview');
      await click('voice-save');
      await screen.findByTestId('voice-record');
      expect(calls[0]).toMatch(/name="isConfidential"\s+true\s/);
      expect(calls[0]).toMatch(/name="durationSeconds"\s+\d+\s/);
      expect(calls[0]).toMatch(/filename="voice-note-[\d-]+\.webm"/);
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    },
    SLOW,
  );

  it(
    'should upload an audio file with its length, and refuse other files',
    async () => {
      const calls = serve([]);
      const { section } = await open();
      await screen.findByTestId('voice-record');
      const pick = (file: File) => {
        const input = section.querySelector<HTMLInputElement>('input[type=file]');
        if (!input) throw new Error('no file input');
        fireEvent.change(input, { target: { files: [file] } });
      };
      pick(new File(['x'], 'contract.pdf'));
      expect((await screen.findByTestId('voice-problem')).textContent).toContain('not accepted');
      pick(new File(['ID3'], 'hearing.mp3'));
      const preview = await screen.findByTestId('voice-preview');
      expect(screen.queryByTestId('voice-problem')).toBeNull();
      Object.defineProperty(preview, 'duration', { value: 61.6 });
      fireEvent.loadedMetadata(preview);
      await click('voice-save');
      await waitFor(() => expect(calls[0]).toMatch(/name="durationSeconds"\s+62\s/));

      await screen.findByTestId('voice-record');
      pick(new File(['ID3'], 'other.mp3'));
      await click('voice-discard');
      await screen.findByTestId('voice-record');
      expect(calls).toHaveLength(1);
    },
    SLOW,
  );

  it(
    'should play a checked note, renew a link that ran out, and offer what cannot be played as a download',
    async () => {
      serve([voice(1)]);
      await open();
      await click(`voice-play-${voice(1).id}`);
      const player = await screen.findByTestId<HTMLAudioElement>(`voice-audio-${voice(1).id}`);
      expect(player.src).toBe('https://files.test/audio-1');
      expect(player.getAttribute('aria-label')).toContain('Layla Haddad');
      // A recording without a length: the player seeks to its end to learn it, then plays from the start.
      let duration = Infinity;
      Object.defineProperty(player, 'duration', { get: () => duration });
      fireEvent.loadedMetadata(player);
      expect(player.currentTime).toBe(1e101);
      duration = 65;
      fireEvent.durationChange(player);
      expect(player.currentTime).toBe(0);

      player.currentTime = 30;
      const later = Date.now() + 901_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      fireEvent.error(player);
      await waitFor(() => expect(player.src).toBe('https://files.test/audio-2'));
      fireEvent.loadedMetadata(player);
      expect(player.currentTime).toBe(30);
      fireEvent.error(player);
      const download = await screen.findByTestId(`voice-download-${voice(1).id}`);
      expect(download.getAttribute('href')).toBe('https://files.test/audio-2');
    },
    SLOW,
  );

  it(
    'should bring the play button back when the connection or the renewal fails, and go on from there',
    async () => {
      serve([voice(1)]);
      await open();
      const id = `voice-audio-${voice(1).id}`;
      await click(`voice-play-${voice(1).id}`);
      const first = await screen.findByTestId<HTMLAudioElement>(id);
      first.currentTime = 12;
      Object.defineProperty(first, 'error', { value: { code: 2 } });
      fireEvent.error(first);
      expect(await screen.findByText(/^Playback was interrupted/)).toBeTruthy();
      await click(`voice-play-${voice(1).id}`);
      const second = await screen.findByTestId<HTMLAudioElement>(id);
      fireEvent.loadedMetadata(second);
      expect(second.currentTime).toBe(12);

      const later = Date.now() + 901_000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      server.use(http.get(api(`${PATH}/:id/download`), () => fail(422, 'STO-004')));
      fireEvent.error(second);
      expect(await screen.findByTestId(`voice-play-${voice(1).id}`)).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should play only checked notes, check a failed one again, and delete one after a confirm (Arabic)',
    async () => {
      const calls = serve([
        voice(1, { status: 'FAILED', canRetry: true }),
        voice(2, { status: 'QUARANTINED', isConfidential: true, canDelete: false }),
        voice(3, { status: 'SCANNING', durationSeconds: null }),
      ]);
      const { section } = await open('ar');
      const card = await screen.findByTestId(`voice-${voice(2).id}`);
      expect(within(card).getByText('محجوبة')).toBeTruthy();
      expect(within(card).getByText('سرّية')).toBeTruthy();
      expect(within(card).queryByRole('button')).toBeNull();
      expect(within(section).getByText('قيد الفحص')).toBeTruthy();
      expect(section.querySelector('[data-testid^=voice-play]')).toBeNull();
      await click(`voice-retry-${voice(1).id}`);
      await waitFor(() => expect(calls).toEqual([`retry ${voice(1).id}`]));
      await click(`voice-delete-${voice(1).id}`);
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'حذف' }),
      );
      await waitFor(() => expect(calls).toContain(`delete ${voice(1).id}`));
    },
    SLOW,
  );

  it(
    'should explain a blocked microphone in Arabic, and a browser that cannot record',
    async () => {
      const { getUserMedia } = fakeMicrophone();
      getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
      serve([]);
      await open('ar');
      await click('voice-record');
      expect((await screen.findByTestId('voice-problem')).textContent).toContain(
        'الميكروفون محظور',
      );
      FakeRecorder.supported = [];
      await click('voice-record');
      await waitFor(() =>
        expect(screen.getByTestId('voice-problem').textContent).toContain('لا يدعم هذا المتصفح'),
      );
    },
    SLOW,
  );

  it(
    'should only show the notes of an archived case',
    async () => {
      serve([voice(1, { status: 'FAILED', canRetry: true })], { status: 'ARCHIVED' });
      await open();
      await screen.findByTestId(`voice-${voice(1).id}`);
      expect(screen.queryByTestId('voice-composer')).toBeNull();
      expect(screen.queryByTestId(`voice-retry-${voice(1).id}`)).toBeNull();
      expect(screen.queryByTestId(`voice-delete-${voice(1).id}`)).toBeNull();
    },
    SLOW,
  );

  it(
    'should ask for a transcript in a language, then show it with the AI notice and correct it (D-298)',
    async () => {
      const calls = serve([voice(1, { canTranscribe: true })]);
      let note = voice(1, { canTranscribe: true });
      const transcript = {
        voiceNoteId: voice(1).id,
        status: 'DONE',
        text: 'The hearing moved to Sunday.',
        language: 'en-US',
        seconds: 65,
        errorCode: null,
        transcribedAt: '2026-12-27T07:00:00.000Z',
        editedAt: null as string | null,
        editedBy: null as { id: string; fullName: string } | null,
        canEdit: true,
      };
      server.use(
        http.get(api(PATH), () => ok([note])),
        http.post(api(`${PATH}/:id/transcript`), async ({ request }) => {
          calls.push(`transcribe ${JSON.stringify(await request.json())}`);
          note = voice(1, { transcriptStatus: 'DONE' });
          return ok({ jobId: voice(7).id, status: 'QUEUED' }, 202);
        }),
        http.get(api(`${PATH}/:id/transcript`), () => ok(transcript)),
        http.patch(api(`${PATH}/:id/transcript`), async ({ request }) => {
          const body = (await request.json()) as { text: string };
          calls.push(`edit ${body.text}`);
          return ok({
            ...transcript,
            text: body.text,
            editedAt: '2026-12-27T08:00:00.000Z',
            editedBy: { id: USER.id, fullName: 'Layla Haddad' },
          });
        }),
      );
      await open();
      const language = await screen.findByTestId(`voice-transcribe-language-${voice(1).id}`);
      fireEvent.mouseDown(within(language).getByRole('combobox'));
      fireEvent.click(await screen.findByTitle('English'));
      await click(`voice-transcribe-${voice(1).id}`);
      await waitFor(() => expect(calls).toContain('transcribe {"language":"EN"}'));
      await click(`voice-transcript-toggle-${voice(1).id}`);
      expect((await screen.findByTestId(`voice-transcript-text-${voice(1).id}`)).textContent).toBe(
        'The hearing moved to Sunday.',
      );
      expect(screen.getByTestId('ai-disclaimer')).toBeTruthy();
      await click(`voice-transcript-edit-${voice(1).id}`);
      fireEvent.change(screen.getByTestId(`voice-transcript-input-${voice(1).id}`), {
        target: { value: 'The hearing moved to Monday.' },
      });
      await click(`voice-transcript-save-${voice(1).id}`);
      await waitFor(() => expect(calls).toContain('edit The hearing moved to Monday.'));
      expect(await screen.findByText(/^Corrected by/)).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should say a transcription is running, or why it failed, and offer none without the right',
    async () => {
      serve([
        voice(1, { transcriptStatus: 'PENDING' }),
        voice(2, { transcriptStatus: 'FAILED', transcriptErrorCode: 'AUTH-103' }),
        voice(3),
      ]);
      await open();
      expect(
        await within(await screen.findByTestId(`voice-${voice(1).id}`)).findByText(
          'Transcribing. The text appears here when it is ready.',
        ),
      ).toBeTruthy();
      expect(
        within(screen.getByTestId(`voice-${voice(2).id}`)).getByText(/did not finish.*plan limit/),
      ).toBeTruthy();
      expect(screen.queryByTestId(`voice-transcribe-${voice(3).id}`)).toBeNull();
    },
    SLOW,
  );

  it(
    'should keep the recorder when the list cannot be loaded',
    async () => {
      serve([]);
      server.use(http.get(api(PATH), () => fail(403, 'AUTH-100')));
      const { section } = await open();
      expect(await within(section).findByTestId('voice-record')).toBeTruthy();
      expect(await within(section).findByRole('button', { name: 'Try again' })).toBeTruthy();
    },
    SLOW,
  );

  describe('tasks suggested from the transcript (MVP-197, D-299)', () => {
    const OMAR = '01920000-0000-7000-8000-0000000007a2';
    const SUMMARY_ID = '01920000-0000-7000-8000-0000000007a1';
    const done = voice(1, { transcriptStatus: 'DONE' });
    const suggestions = {
      id: SUMMARY_ID,
      sourceType: 'VOICE_NOTE',
      sourceId: done.id,
      fileId: ID,
      versionNumber: null,
      language: 'EN',
      summary: 'The client accepted the settlement offer.',
      keyFacts: [],
      keyLegalIssues: [],
      parties: [],
      dates: [],
      nextSteps: [
        { action: 'Prepare the settlement agreement', dueInDays: 7, assigneeHint: 'Omar' },
        { action: 'Call the client', dueInDays: null, assigneeHint: null },
      ],
      riskAssessment: null,
      provider: 'fake',
      model: 'fake-1',
      promptVersion: 'voice-note-tasks.v1',
      chunks: 1,
      createdAt: '2026-12-22T08:00:00.000Z',
    };

    it(
      'should suggest tasks, let the user edit and pick them, and create only the picked ones',
      async () => {
        serve([done]);
        let stored: unknown[] = [];
        const asked: unknown[] = [];
        const created: unknown[] = [];
        server.use(
          http.get(api('users/directory'), () =>
            ok([
              { id: USER.id, fullName: 'Layla Haddad', role: 'OFFICE_MANAGER' },
              { id: OMAR, fullName: 'Omar Saleh', role: 'LAWYER' },
            ]),
          ),
          http.get(api('ai/summaries'), () => ok(stored)),
          http.post(api('ai/summaries'), async ({ request }) => {
            asked.push(await request.json());
            stored = [suggestions];
            return ok(suggestions);
          }),
          http.post(api(`ai/summaries/${SUMMARY_ID}/create-tasks`), async ({ request }) => {
            created.push(await request.json());
            return ok([], 201);
          }),
        );
        await open();
        await click(`voice-suggest-${done.id}`);
        await waitFor(() =>
          expect(asked).toEqual([{ sourceType: 'VOICE_NOTE', sourceId: done.id, language: 'EN' }]),
        );
        const list = await screen.findByTestId(`voice-tasks-${done.id}`);
        expect(list.textContent).toContain('The client accepted the settlement offer.');
        expect(list.textContent).toContain('Mentioned: ⁨Omar⁩');
        expect(within(list).getByTestId('ai-disclaimer')).toBeTruthy();
        const create = within(list).getByTestId(`voice-tasks-create-${done.id}`);
        expect(create.closest('button')?.disabled).toBe(true);

        fireEvent.click(within(list).getByTestId('voice-task-pick-0'));
        const title = within(list).getByTestId('voice-task-title-0');
        expect((title as HTMLInputElement).value).toBe('Prepare the settlement agreement');
        // The colleague the note named is preselected; the user can still change it.
        await waitFor(() =>
          expect(within(list).getByTestId('voice-task-assignee-0').textContent).toContain(
            'Omar Saleh',
          ),
        );
        fireEvent.change(title, { target: { value: ' ' } });
        // Announced (the AI disclaimer is an alert too, so the message is found by its text).
        expect(
          within(list).getByText('Each selected task needs a title.').getAttribute('role'),
        ).toBe('alert');
        expect(create.closest('button')?.disabled).toBe(true);
        fireEvent.change(title, { target: { value: 'Draft the settlement agreement' } });
        fireEvent.click(within(list).getByTestId('voice-task-pick-1'));
        fireEvent.click(create);
        await waitFor(() =>
          expect(created).toEqual([
            {
              selected: [
                {
                  index: 0,
                  title: 'Draft the settlement agreement',
                  dueDate: '2026-12-29',
                  assigneeId: OMAR,
                },
                { index: 1, title: 'Call the client', dueDate: null },
              ],
            },
          ]),
        );
        expect(await within(list).findAllByText('Task created')).toHaveLength(2);
      },
      SLOW,
    );

    it(
      'should offer nothing on a confidential note or without a transcript, and speak Arabic',
      async () => {
        serve([
          voice(1, { transcriptStatus: 'DONE', isConfidential: true }),
          voice(2, { transcriptStatus: 'PENDING' }),
          voice(3, { transcriptStatus: 'DONE' }),
        ]);
        await open('ar');
        const button = await screen.findByTestId(`voice-suggest-${voice(3).id}`);
        expect(button.textContent).toBe('اقتراح مهام');
        expect(screen.queryByTestId(`voice-suggest-${voice(1).id}`)).toBeNull();
        expect(screen.queryByTestId(`voice-suggest-${voice(2).id}`)).toBeNull();
      },
      SLOW,
    );
  });
});
