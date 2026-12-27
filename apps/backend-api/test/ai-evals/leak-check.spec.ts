import { join } from 'node:path';

import { evidenceChecks, loadEvidenceFixtures, runEvidenceEvals } from './evidence-harness';
import { countLeaks, leakCheck } from './leak-check';
import { FakeAiProvider } from '../../src/modules/ai/providers/fake.provider';

const fixtures = join(__dirname, 'fixtures');

describe('redaction leak check (D-295)', () => {
  it('should find names across Arabic spellings and identifiers across separators and Arabic-Indic digits', () => {
    expect(countLeaks(['المؤجر سَامِر الاختبارى'], ['سامر الاختباري'])).toBe(1);
    expect(countLeaks(['call ٠٥٩٩ ١٢٣ ٤٥٦ today'], ['0599-123-456'])).toBe(1);
    expect(
      countLeaks(['IBAN PS92 PALS 0000 0000 0400 1234 5670 2'], ['PS92PALS000000000400123456702']),
    ).toBe(1);
    expect(countLeaks(['[PARTY_1] called [PHONE_1]'], ['Daniel Testmore', '0599123456'])).toBe(0);
    // A term counts once however often it appears.
    expect(
      countLeaks(['Daniel Testmore and Daniel Testmore'], ['Daniel Testmore', 'Daniel Testmore']),
    ).toBe(1);
  });

  it('should pass on a run without leaks and fail on any leak', () => {
    expect(leakCheck([{ leaks: 0 }, { leaks: 0 }]).pass).toBe(true);
    expect(leakCheck([{ leaks: 0 }, { leaks: 2 }])).toMatchObject({ value: '2', pass: false });
  });

  it('should not send a file whose name the redactor cannot see, and fail the run', async () => {
    const [file] = loadEvidenceFixtures(join(fixtures, 'evidence'));
    if (!file) throw new Error('no fixtures');
    // A name missing from `names` is not hidden (D-131 limit), so listing it only in `neverSent` must stop the call.
    const leaky = { ...file, names: [], neverSent: [...file.names] };
    const fake = new FakeAiProvider();
    const run = await runEvidenceEvals([leaky], fake);
    expect(fake.requests).toHaveLength(0);
    expect(run.results[0]).toMatchObject({ leaks: file.names.length, schemaValid: false });
    expect(run.results[0]?.error).toMatch(/^not sent: redaction left/);
    expect(evidenceChecks(run).find((c) => c.name.startsWith('Names and identifiers'))?.pass).toBe(
      false,
    );
  });
});
