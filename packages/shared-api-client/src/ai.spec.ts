import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { aiApi } from './ai.js';
import { createApiClient } from './api-client.js';

const ORIGIN = 'http://api.test';
const url = (path: string) => `${ORIGIN}/api/v1/${path}`;
const meta = { timestamp: '2026-11-09T10:00:00.000Z', requestId: 'req-12345678' };
const ok = (data: unknown, status = 200) =>
  HttpResponse.json({ success: true, data, meta }, { status });
const DOC = '01920000-0000-7000-8000-0000000000d1';
const FILE = '01920000-0000-7000-8000-0000000000f1';
const SUMMARY = {
  id: '01920000-0000-7000-8000-0000000000a1',
  sourceType: 'DOCUMENT',
  sourceId: DOC,
  fileId: FILE,
  versionNumber: 1,
  language: 'EN',
  summary: 'A lease dispute.',
  keyFacts: ['Rent unpaid'],
  keyLegalIssues: ['Eviction'],
  parties: ['Omar'],
  dates: [{ date: '2026-01-01', event: 'Lease start' }],
  nextSteps: [],
  riskAssessment: null,
  provider: 'fake',
  model: 'fake-1',
  promptVersion: 'document-summary.v1',
  chunks: 1,
  createdAt: '2026-11-09T09:00:00.000Z',
};
const JOB = '01920000-0000-7000-8000-0000000000b1';

const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const api = () =>
  aiApi(
    createApiClient({
      baseURL: ORIGIN,
      realm: 'office',
      getToken: () => 'access-1',
      setToken: () => undefined,
      onAuthFailure: () => undefined,
    }),
  );

describe('aiApi (D-148)', () => {
  it('should list by file and by document', async () => {
    const queries: string[] = [];
    server.use(
      http.get(url('ai/summaries'), ({ request }) => {
        queries.push(new URL(request.url).search);
        return ok(
          queries.length === 1
            ? [
                {
                  ...SUMMARY,
                  source: { type: 'DOCUMENT', id: DOC, name: 'a.pdf', isConfidential: false },
                },
              ]
            : [SUMMARY],
        );
      }),
    );
    await expect(api().byFile(FILE)).resolves.toHaveLength(1);
    await expect(api().byDocument(DOC)).resolves.toEqual([SUMMARY]);
    expect(queries[0]).toBe(`?fileId=${FILE}`);
    expect(queries[1]).toBe(`?sourceType=DOCUMENT&sourceId=${DOC}`);
  });

  it('should tell a stored summary from a queued job and send force', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(url('ai/summaries'), async ({ request }) => {
        const body = (await request.json()) as { force?: boolean };
        bodies.push(body);
        return body.force ? ok({ jobId: JOB, status: 'QUEUED' }, 202) : ok(SUMMARY);
      }),
    );
    await expect(
      api().request({ sourceType: 'DOCUMENT', sourceId: DOC, language: 'EN', force: false }),
    ).resolves.toMatchObject({ id: SUMMARY.id });
    await expect(
      api().request({ sourceType: 'DOCUMENT', sourceId: DOC, language: 'EN', force: true }),
    ).resolves.toEqual({ jobId: JOB, status: 'QUEUED' });
    expect(bodies[1]).toMatchObject({ force: true });
  });

  it('should post feedback and read a job and the usage', async () => {
    let feedback: unknown;
    server.use(
      http.post(url(`ai/summaries/${SUMMARY.id}/feedback`), async ({ request }) => {
        feedback = await request.json();
        return ok({ id: JOB }, 201);
      }),
      http.get(url(`jobs/${JOB}`), () =>
        ok({
          id: JOB,
          type: 'summarize-document',
          status: 'FAILED',
          sourceType: 'DOCUMENT',
          sourceId: DOC,
          errorCode: 'AI-001',
          result: null,
          createdAt: '2026-11-09T09:00:00.000Z',
          updatedAt: '2026-11-09T09:00:01.000Z',
          finishedAt: '2026-11-09T09:00:01.000Z',
        }),
      ),
      http.get(url('ai/usage'), () =>
        ok({ used: 2, quota: 5, remaining: 3, resetsAt: '2026-12-01T00:00:00.000Z' }),
      ),
    );
    await expect(
      api().feedback(SUMMARY.id, { reason: 'INACCURATE', comment: 'x' }),
    ).resolves.toEqual({ id: JOB });
    expect(feedback).toEqual({ reason: 'INACCURATE', comment: 'x' });
    await expect(api().job(JOB)).resolves.toMatchObject({ errorCode: 'AI-001' });
    await expect(api().usage()).resolves.toMatchObject({ remaining: 3 });
  });

  it('should read the summaries of a session and send the picked next steps (D-179)', async () => {
    const seen: string[] = [];
    server.use(
      http.get(url('ai/summaries'), ({ request }) => {
        seen.push(new URL(request.url).search);
        return ok([SUMMARY]);
      }),
      http.post(url(`ai/summaries/${SUMMARY.id}/create-tasks`), async ({ request }) => {
        seen.push(await request.text());
        return ok([], 201);
      }),
    );
    await expect(api().bySession(DOC)).resolves.toEqual([SUMMARY]);
    await expect(api().createTasks(SUMMARY.id, { selected: [{ index: 1 }] })).resolves.toEqual([]);
    expect(seen).toEqual([`?sourceType=SESSION&sourceId=${DOC}`, '{"selected":[{"index":1}]}']);
  });

  it("should read a voice note's suggestions, with a hint defaulting to null, and send a cleared date (D-299)", async () => {
    const seen: string[] = [];
    const steps = [
      { action: 'Prepare the agreement', dueInDays: 7, assigneeHint: 'Sarah' },
      { action: 'Call the client', dueInDays: null },
    ];
    server.use(
      http.get(url('ai/summaries'), ({ request }) => {
        seen.push(new URL(request.url).search);
        return ok([{ ...SUMMARY, sourceType: 'VOICE_NOTE', nextSteps: steps }]);
      }),
      http.post(url(`ai/summaries/${SUMMARY.id}/create-tasks`), async ({ request }) => {
        seen.push(await request.text());
        return ok([], 201);
      }),
    );
    const [suggestions] = await api().byVoiceNote(DOC);
    expect(suggestions?.nextSteps).toEqual([
      { action: 'Prepare the agreement', dueInDays: 7, assigneeHint: 'Sarah' },
      { action: 'Call the client', dueInDays: null, assigneeHint: null },
    ]);
    await api().createTasks(SUMMARY.id, { selected: [{ index: 0, dueDate: null }] });
    expect(seen).toEqual([
      `?sourceType=VOICE_NOTE&sourceId=${DOC}`,
      '{"selected":[{"index":0,"dueDate":null}]}',
    ]);
  });
});

describe('aiApi research (D-256)', () => {
  const RESEARCH = {
    answer: 'One month.',
    citations: [{ url: 'https://muqtafi.birzeit.edu/law/9', title: 'Labour Law', date: null }],
    jurisdictionNote: null,
    unsourced: false,
    jurisdiction: 'PALESTINE',
    language: 'EN',
    provider: 'fake',
    model: 'fake-1',
    promptVersion: 'legal-research.v1',
    createdAt: '2026-11-27T09:00:00.000Z',
  };

  it('should tell a queued job from a recent answer and read a job answer', async () => {
    let calls = 0;
    server.use(
      http.post(url('ai/research'), () =>
        ++calls === 1 ? ok({ jobId: JOB, status: 'QUEUED' }, 202) : ok(RESEARCH),
      ),
      http.get(url(`ai/research/${JOB}`), () => ok(RESEARCH)),
    );
    const body = { question: 'Notice period?', language: 'EN' } as const;
    await expect(api().research(body)).resolves.toEqual({ jobId: JOB, status: 'QUEUED' });
    await expect(api().research(body)).resolves.toEqual(RESEARCH);
    await expect(api().researchResult(JOB)).resolves.toEqual(RESEARCH);
  });
});

describe('aiApi case questions (D-290)', () => {
  it('should queue a question about a file and read its answer', async () => {
    const answer = {
      status: 'NOT_FOUND',
      answer: null,
      citations: [],
      documentsSearched: 2,
      language: 'EN',
      provider: 'fake',
      model: 'fake-1',
      promptVersion: 'case-qa.v1',
      createdAt: '2026-12-23T09:00:00.000Z',
    };
    server.use(
      http.post(url(`cases/${FILE}/questions`), () => ok({ jobId: JOB, status: 'QUEUED' }, 202)),
      http.get(url(`cases/${FILE}/questions/${JOB}`), () => ok(answer)),
    );
    await expect(
      api().askCase(FILE, { question: 'When was it signed?', language: 'EN' }),
    ).resolves.toEqual({ jobId: JOB, status: 'QUEUED' });
    await expect(api().caseAnswer(FILE, JOB)).resolves.toEqual(answer);
  });
});

describe('aiApi contract analysis (D-282)', () => {
  const ANALYSIS = {
    id: '01920000-0000-7000-8000-0000000000c1',
    documentId: DOC,
    fileId: FILE,
    versionNumber: 1,
    language: 'EN',
    jurisdiction: 'PALESTINE',
    riskScore: 70,
    riskLevel: 'HIGH',
    clauses: [{ title: 'Penalty', excerpt: 'pays 10%', risk: 'HIGH', explanation: 'Too high.' }],
    missingClauses: ['Governing law'],
    recommendations: ['Add a governing law clause'],
    droppedClauses: 0,
    provider: 'fake',
    model: 'fake-1',
    promptVersion: 'contract-analysis.v1',
    chunks: 1,
    createdAt: '2026-12-06T09:00:00.000Z',
  };

  it('should list the analyses and tell a stored one from a queued job', async () => {
    const bodies: unknown[] = [];
    const path = url(`documents/${DOC}/contract-analysis`);
    server.use(
      http.get(path, () => ok([ANALYSIS])),
      http.post(path, async ({ request }) => {
        bodies.push(await request.json());
        return bodies.length === 1 ? ok({ jobId: JOB, status: 'QUEUED' }, 202) : ok(ANALYSIS);
      }),
    );
    await expect(api().contractAnalyses(DOC)).resolves.toEqual([ANALYSIS]);
    await expect(api().analyseContract(DOC, { language: 'EN' })).resolves.toEqual({
      jobId: JOB,
      status: 'QUEUED',
    });
    await expect(api().analyseContract(DOC, { language: 'EN', force: true })).resolves.toEqual(
      ANALYSIS,
    );
    expect(bodies).toEqual([{ language: 'EN' }, { language: 'EN', force: true }]);
  });
});
