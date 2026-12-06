import { join } from 'node:path';

import {
  contractChecks,
  fakeAnalysis,
  loadContractFixtures,
  recalled,
  renderContractReport,
  runContractEvals,
} from './contract-harness';
import { ProviderUnavailableError } from '../../src/modules/ai/providers/ai-provider';
import { FakeAiProvider } from '../../src/modules/ai/providers/fake.provider';

const fixtures = loadContractFixtures(join(__dirname, 'fixtures', 'contract'));

describe('contract evals (D-274)', () => {
  it('should hold 3 synthetic contracts per language, each quoting only its own names', () => {
    expect(fixtures.filter((f) => f.language === 'ar')).toHaveLength(3);
    expect(fixtures.filter((f) => f.language === 'en')).toHaveLength(3);
    for (const fixture of fixtures) {
      const text = fixture.text.join('\n');
      for (const name of fixture.names) expect(text).toContain(name);
    }
  });

  it('should match expected items on folded Arabic and any of their words', () => {
    expect(recalled([['غرامه'], ['تحكيم', 'نزاع']], ['تدفع غرامةً عالية'])).toBe(1);
    expect(recalled([['Penalty']], ['a PENALTY clause'])).toBe(1);
  });

  it('should pass the harness check when the fake answers with the expectations', async () => {
    const fake = new FakeAiProvider();
    fake.script(...fixtures.map((f) => ({ json: fakeAnalysis(f) })));
    const run = await runContractEvals(fixtures, fake);
    expect(contractChecks(run).every((c) => c.pass)).toBe(true);
    expect(renderContractReport(run, '2026-12-06')).toContain('HARNESS CHECK ONLY');
    // The redactor hid the fixture's names from the provider.
    expect(fake.requests.map((r) => r.user).join()).not.toContain('Samir Testwood');
  });

  it('should drop invented excerpts, repair once, and count schema and provider failures apart', async () => {
    const [lease] = fixtures;
    if (!lease) throw new Error('no fixtures');
    const fake = new FakeAiProvider();
    const invented = {
      ...fakeAnalysis(lease),
      clauses: [{ title: 'x', excerpt: 'never in the text', risk: 'LOW', explanation: 'x' }],
    };
    fake.script(
      { text: 'not json' },
      { json: invented },
      { text: 'no' },
      { text: 'still no' },
      { error: new ProviderUnavailableError('fake', 'rate-limited', 429) },
    );
    const run = await runContractEvals([lease, lease, lease], fake);
    expect(run.results.map((r) => [r.schemaValid, r.providerError, r.droppedClauses])).toEqual([
      [true, false, 1],
      [false, false, 0],
      [false, true, 0],
    ]);
    const report = renderContractReport({ ...run, provider: 'openai' }, '2026-12-06');
    expect(report).toContain('Result: **FAIL**');
    expect(contractChecks({ ...run, results: [] }).every((c) => c.pass)).toBe(false);
  });
});
