import { join } from 'node:path';

import {
  evidenceChecks,
  fakeEvidence,
  loadEvidenceFixtures,
  renderEvidenceReport,
  runEvidenceEvals,
} from './evidence-harness';
import { ProviderUnavailableError } from '../../src/modules/ai/providers/ai-provider';
import { FakeAiProvider } from '../../src/modules/ai/providers/fake.provider';

const fixtures = loadEvidenceFixtures(join(__dirname, 'fixtures', 'evidence'));

describe('evidence evals (D-281)', () => {
  it('should hold 5 synthetic files whose claims name their own documents', () => {
    expect(fixtures).toHaveLength(5);
    for (const { documents, claims, names } of fixtures) {
      const known = documents.map((d) => d.name);
      for (const claim of claims) expect(known).toEqual(expect.arrayContaining(claim.supportedBy));
      const text = documents.map((d) => d.text).join('\n');
      for (const name of names) expect(text).toContain(name);
    }
  });

  it('should pass the harness check when the fake answers with the expectations', async () => {
    const fake = new FakeAiProvider();
    fake.script(...fixtures.map((f) => ({ json: fakeEvidence(f) })));
    const run = await runEvidenceEvals(fixtures, fake);
    expect(evidenceChecks(run).filter((c) => !c.pass)).toEqual([]);
    expect(renderEvidenceReport(run, '2026-12-20')).toContain('HARNESS CHECK ONLY');
    // The redactor hid the fixtures' names from the provider.
    const sent = fake.requests.map((r) => r.user).join();
    for (const name of fixtures.flatMap((f) => f.names)) expect(sent).not.toContain(name);
  });

  it('should count invented excerpts and wrong pairs, repair once, and tell schema and provider failures apart', async () => {
    const [file] = fixtures;
    if (!file) throw new Error('no fixtures');
    const entry = (document: string, excerpt: string) => ({
      document,
      excerpt,
      strength: 'WEAK',
      rationale: 'x',
    });
    const wrong = {
      claims: [
        {
          claim: 'C1',
          evidence: [
            entry('D1', 'never written in the lease'),
            entry('D3', 'Price offer for repainting the stairs'),
          ],
          missing: [],
        },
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
    const run = await runEvidenceEvals([file, file, file], fake);
    expect(
      run.results.map((r) => [r.schemaValid, r.providerError, r.found, r.proposed, r.dropped]),
    ).toEqual([
      [true, false, 0, 1, 1],
      [false, false, 0, 0, 0],
      [false, true, 0, 0, 0],
    ]);
    expect(renderEvidenceReport({ ...run, provider: 'openai' }, '2026-12-20')).toContain(
      'Result: **FAIL**',
    );
    expect(
      evidenceChecks({ ...run, results: [] }).some((c) => c.name !== 'Provider errors' && c.pass),
    ).toBe(false);
  });
});
