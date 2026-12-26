import { join } from 'node:path';

import {
  caseQaChecks,
  fakeCaseAnswer,
  loadCaseQaPairs,
  renderCaseQaReport,
  runCaseQaEvals,
} from './case-qa-harness';
import { ProviderUnavailableError } from '../../src/modules/ai/providers/ai-provider';
import { FakeAiProvider } from '../../src/modules/ai/providers/fake.provider';

const pairs = loadCaseQaPairs(join(__dirname, 'fixtures', 'case-qa'));

describe('case question evals (D-290)', () => {
  it('should hold 17 synthetic questions, in both languages, that name documents of their file', () => {
    expect(pairs).toHaveLength(17);
    expect(new Set(pairs.map((p) => p.file.language))).toEqual(new Set(['ar', 'en']));
    expect(pairs.some((p) => p.answeredBy.length === 0)).toBe(true);
    for (const { file, answeredBy } of pairs) {
      expect(file.documents.map((d) => d.name)).toEqual(expect.arrayContaining([...answeredBy]));
      const text = file.documents.map((d) => d.text).join('\n');
      for (const name of file.names) expect(text).toContain(name);
    }
  });

  it('should pass the harness check when the fake answers with the expectations', async () => {
    const fake = new FakeAiProvider();
    fake.script(...pairs.map((pair) => ({ json: fakeCaseAnswer(pair) })));
    const run = await runCaseQaEvals(pairs, fake);
    expect(caseQaChecks(run).filter((c) => !c.pass)).toEqual([]);
    expect(renderCaseQaReport(run, '2026-12-23')).toContain('HARNESS CHECK ONLY');
    // The redactor hid the fixtures' names from the provider.
    const sent = fake.requests.map((r) => r.user).join();
    for (const name of pairs.flatMap((p) => p.file.names)) expect(sent).not.toContain(name);
  });

  it('should count wrong and invented citations, repair once, and tell schema and provider failures apart', async () => {
    const [rent] = pairs;
    if (!rent) throw new Error('no fixtures');
    const wrong = {
      found: true,
      answer: 'x [P2] y [P1]',
      citations: [
        { passage: 'P2', quote: 'Account statement for January to June 2025' },
        { passage: 'P1', quote: 'never written in the lease' },
      ],
    };
    const fake = new FakeAiProvider();
    fake.script(
      { text: 'not json' },
      { json: wrong },
      { text: 'no' },
      { text: 'still no' },
      { error: new ProviderUnavailableError('fake', 'rate-limited', 429) },
    );
    const run = await runCaseQaEvals([rent, rent, rent], fake);
    expect(
      run.results.map((r) => [r.schemaValid, r.providerError, r.found, r.cited, r.dropped]),
    ).toEqual([
      // The invented quote and its marker.
      [true, false, 0, 1, 2],
      [false, false, 0, 0, 0],
      [false, true, 0, 0, 0],
    ]);
    expect(run.results[0]?.status).toBe('PARTIALLY_VERIFIED');
    expect(renderCaseQaReport({ ...run, provider: 'openai' }, '2026-12-23')).toContain(
      'Result: **FAIL**',
    );
    expect(
      caseQaChecks({ ...run, results: [] }).some((c) => c.name !== 'Provider errors' && c.pass),
    ).toBe(false);
  });
});
