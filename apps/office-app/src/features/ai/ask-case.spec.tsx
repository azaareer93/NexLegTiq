import type { CaseAnswer } from '@nexlegtiq/shared-contracts';
import { LANGUAGE_STORAGE_KEY } from '@nexlegtiq/shared-ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';

import { AskCasePanel } from './AskCasePanel';
import { AppRoot } from '../../app/app-root';
import { api, fail, http, ok, server, setupTestServer, signedIn } from '../../test/render-app';
import { cutPassage } from '../cases/documents/preview/TextPane';

setupTestServer();

const COLD = 20_000;
const SLOW = 60_000;
const FILE = '01920000-0000-7000-8000-0000000001f1';
const DOC = '01920000-0000-7000-8000-0000000000d9';
const JOB = '01920000-0000-7000-8000-0000000000b1';
const QUOTE = 'بدل الإيجار الشهري 3,000 شيكل';
/** The quote is on the second text page. */
const START = 20_010;

const ANSWER: CaseAnswer = {
  status: 'VERIFIED',
  answer: 'The monthly rent is 3,000 shekels [1]. See also [7].',
  citations: [
    {
      number: 1,
      document: { id: DOC, name: 'عقد الإيجار.pdf', versionNumber: 2 },
      chunkIndex: 6,
      quote: QUOTE,
      start: START,
      end: START + QUOTE.length,
    },
  ],
  documentsSearched: 3,
  language: 'EN',
  provider: 'fake',
  model: 'fake-model-1',
  promptVersion: 'case-qa.v1',
  createdAt: '2026-12-23T09:00:00.000Z',
};
const JOB_ROW = {
  id: JOB,
  type: 'case-question',
  status: 'SUCCEEDED',
  sourceType: null,
  sourceId: null,
  errorCode: null,
  result: null,
  createdAt: '2026-12-23T09:00:00.000Z',
  updatedAt: '2026-12-23T09:00:05.000Z',
  finishedAt: '2026-12-23T09:00:05.000Z',
};
const document = (currentVersion: number) => ({
  id: DOC,
  fileId: FILE,
  folderId: null,
  sessionId: null,
  name: 'عقد الإيجار.pdf',
  originalFilename: 'lease.pdf',
  documentType: 'EVIDENCE',
  mimeType: 'application/pdf',
  sizeBytes: 1000,
  currentVersion,
  status: 'READY',
  ocrStatus: 'DONE',
  processingErrorCode: null,
  language: 'AR',
  isConfidential: false,
  sharedWithClient: false,
  uploadedBy: { id: FILE, fullName: 'Sami Nasser' },
  createdAt: '2026-10-02T09:00:00.000Z',
  updatedAt: '2026-10-03T09:00:00.000Z',
});

function serve({ answer = ANSWER, job = JOB_ROW as object, version = 2 } = {}) {
  const calls = { asked: [] as unknown[], pages: [] as (string | null)[], links: 0 };
  server.use(
    http.post(api(`cases/${FILE}/questions`), async ({ request }) => {
      calls.asked.push(await request.json());
      return ok({ jobId: JOB, status: 'QUEUED' }, 202);
    }),
    http.get(api(`jobs/${JOB}`), () => ok({ ...JOB_ROW, ...job } as never)),
    http.get(api(`cases/${FILE}/questions/${JOB}`), () => ok(answer as never)),
    http.get(api('ai/usage'), () =>
      ok({ used: 1, quota: 5, remaining: 4, resetsAt: '2027-01-01T00:00:00.000Z' }),
    ),
    http.get(api(`documents/${DOC}`), () => ok(document(version))),
    http.get(api(`documents/${DOC}/download`), () => {
      calls.links += 1;
      return fail(422, 'BIZ-015');
    }),
    http.get(api(`documents/${DOC}/text`), ({ request }) => {
      const page = new URL(request.url).searchParams.get('page');
      calls.pages.push(page);
      return ok({
        versionNumber: version,
        ocrStatus: 'DONE',
        page: Number(page),
        totalPages: 2,
        text: page === '2' ? `0123456789${QUOTE} end` : 'First page',
      });
    }),
  );
  return calls;
}

function renderPanel(locale: 'en' | 'ar' = 'en') {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, locale);
  signedIn({ uiLanguage: locale === 'ar' ? 'AR' : 'EN' });
  const onAiOff = vi.fn();
  render(
    <AppRoot>
      <AskCasePanel fileId={FILE} onAiOff={onAiOff} />
    </AppRoot>,
  );
  return onAiOff;
}

async function ask(question = 'How much is the rent?') {
  fireEvent.change(await screen.findByTestId('ask-question', {}, { timeout: COLD }), {
    target: { value: question },
  });
  fireEvent.click(screen.getByTestId('ask-submit'));
}
const answered = () => screen.findByTestId('ask-answer', {}, { timeout: COLD });

const scrollIntoView = vi.fn();
beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
});

describe('Ask about a file (D-290)', () => {
  it(
    'should answer with the disclaimer, isolated markers and each source as document, version and passage',
    async () => {
      const calls = serve();
      renderPanel();
      await ask('  How much is the rent?  ');
      const answer = await answered();
      expect(calls.asked).toEqual([{ question: 'How much is the rent?', language: 'EN' }]);
      expect(within(answer).getByTestId('ai-disclaimer')).toBeTruthy();
      expect(within(answer).getByTestId('ask-marker-1').closest('bdi')).toBeTruthy();
      // A number that is not a citation stays text.
      expect(within(answer).getByTestId('ask-answer-text').textContent).toContain('See also');
      expect(within(answer).queryByTestId('ask-marker-7')).toBeNull();
      const source = within(answer).getByTestId('ask-source-1');
      expect(source.textContent).toContain('عقد الإيجار.pdf');
      expect(source.textContent).toContain('Version 2 · passage 7');
      const quote = within(source).getByText(QUOTE);
      expect(quote.style.unicodeBidi).toBe('plaintext');
      expect(screen.queryByTestId('ask-partial')).toBeNull();
      // Ready for the next question; the answered one stays.
      expect((screen.getByTestId('ask-question') as HTMLTextAreaElement).value).toBe('');
      expect(screen.getByText('How much is the rent?')).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should open the document text at the quoted passage, marked, without fetching the file itself',
    async () => {
      const calls = serve();
      renderPanel('ar');
      await ask('كم بدل الإيجار؟');
      fireEvent.click(within(await answered()).getByTestId('ask-marker-1'));
      const text = await screen.findByTestId('document-text', {}, { timeout: COLD });
      expect([...text.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([QUOTE]);
      expect(calls).toMatchObject({
        pages: ['2'],
        links: 0,
        asked: [{ question: 'كم بدل الإيجار؟', language: 'AR' }],
      });
      expect(scrollIntoView).toHaveBeenCalled();
      expect(screen.queryByTestId('document-passage-older')).toBeNull();
    },
    SLOW,
  );

  it(
    'should say so when the quoted version was replaced, and mark nothing',
    async () => {
      serve({ version: 3 });
      renderPanel();
      await ask();
      fireEvent.click(within(await answered()).getByRole('button', { name: 'عقد الإيجار.pdf' }));
      expect(
        await screen.findByTestId('document-passage-older', {}, { timeout: COLD }),
      ).toBeTruthy();
      expect(screen.getByTestId('document-text').querySelector('mark')).toBeNull();
    },
    SLOW,
  );

  it(
    'should label a partly verified answer',
    async () => {
      serve({ answer: { ...ANSWER, status: 'PARTIALLY_VERIFIED' } });
      renderPanel();
      await ask();
      expect(within(await answered()).getByTestId('ask-partial')).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should say when the documents hold no answer',
    async () => {
      serve({ answer: { ...ANSWER, status: 'NOT_FOUND', answer: null, citations: [] } });
      renderPanel();
      await ask();
      const answer = await answered();
      expect(within(answer).getByTestId('ask-not-found')).toBeTruthy();
      expect(within(answer).getByTestId('ai-disclaimer')).toBeTruthy();
      expect(within(answer).queryByTestId('ask-answer-text')).toBeNull();
    },
    SLOW,
  );

  it(
    'should show a pending question, then a failed job with its reason',
    async () => {
      const job = { status: 'RUNNING', finishedAt: null } as Record<string, unknown>;
      serve({ job });
      renderPanel();
      await ask();
      expect(await screen.findByTestId('ask-pending', {}, { timeout: COLD })).toBeTruthy();
      Object.assign(job, { status: 'FAILED', errorCode: 'AI-001' });
      expect(await screen.findByTestId('ask-failed', {}, { timeout: COLD })).toBeTruthy();
    },
    SLOW,
  );

  it(
    'should say why a question was refused: not ready, quota, AI off, answer out of reach',
    async () => {
      serve();
      const refuse = (status: number, code: string) =>
        server.use(http.post(api(`cases/${FILE}/questions`), () => fail(status, code)));
      const onAiOff = renderPanel();
      refuse(422, 'BIZ-034');
      await ask();
      expect(
        await screen.findByText(/documents are not ready for questions/, {}, { timeout: COLD }),
      ).toBeTruthy();
      refuse(403, 'AUTH-103');
      await ask();
      expect(await screen.findByTestId('ask-quota')).toBeTruthy();
      expect(onAiOff).not.toHaveBeenCalled();
      refuse(403, 'AI-005');
      await ask();
      await waitFor(() => expect(onAiOff).toHaveBeenCalled());
      serve();
      server.use(http.get(api(`cases/${FILE}/questions/${JOB}`), () => fail(404, 'RES-001')));
      await ask();
      const question = await screen.findByTestId(`ask-question-${JOB}`);
      expect(await within(question).findByRole('alert', {}, { timeout: COLD })).toBeTruthy();
    },
    SLOW,
  );

  it.each(['en', 'ar'] as const)(
    'should have no accessibility violations in %s',
    async (locale) => {
      serve();
      renderPanel(locale);
      await ask();
      await answered();
      const results = await axe.run(screen.getByTestId('ask-case'), {
        rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
      });
      expect(results.violations.map((v) => v.id)).toEqual([]);
    },
    SLOW,
  );
});

describe('cutPassage', () => {
  it('should mark the part of a passage a page holds, across two pages', () => {
    const passage = { versionNumber: 1, start: 19_998, end: 20_003 };
    expect(cutPassage('x'.repeat(20_000), 1, passage).at(-1)).toEqual({ text: 'xx', match: true });
    expect(cutPassage('abcdef', 2, passage)).toEqual([
      { text: 'abc', match: true },
      { text: 'def', match: false },
    ]);
    expect(cutPassage('abc', 3, passage)).toEqual([{ text: 'abc', match: false }]);
  });
});
