import { toSuggestions } from './evidence-output';
import type { EvidenceOutput } from '../ai/prompts/evidence-suggestions.v1';

const CLAIMS = [{ ref: 'C1', id: 'claim-1' }];
const DOCS = [
  {
    ref: 'D1',
    id: 'doc-1',
    versionNumber: 2,
    text: 'The tenant paid\n  the "March" rent on time.',
  },
  {
    ref: 'D2',
    id: 'doc-2',
    versionNumber: 1,
    text: 'أقرَّ المستأجرُ باستلام الإنذار بتاريخ ٣ آذار',
  },
];
const item = (document: string, excerpt: string) => ({
  document,
  excerpt,
  strength: 'STRONG' as const,
  rationale: 'why',
});
const output = (
  evidence: EvidenceOutput['claims'][number]['evidence'],
  missing: string[] = [],
  claim = 'C1',
): EvidenceOutput => ({ claims: [{ claim, evidence, missing }] });

describe('toSuggestions (D-281)', () => {
  it('should keep an excerpt found in the version read, whatever its spacing, case and quote marks', () => {
    expect(
      toSuggestions(output([item('D1', 'the tenant paid the March rent')]), CLAIMS, DOCS),
    ).toEqual({
      suggestions: [
        {
          kind: 'SUPPORT',
          claimId: 'claim-1',
          documentId: 'doc-1',
          versionNumber: 2,
          excerpt: 'the tenant paid the March rent',
          strength: 'STRONG',
          rationale: 'why',
        },
      ],
      dropped: 0,
    });
  });

  it('should match Arabic text without its diacritics and letter variants', () => {
    const evidence = [item('D2', 'اقر المستأجر باستلام الانذار')];
    expect(toSuggestions(output(evidence), CLAIMS, DOCS).suggestions).toHaveLength(1);
  });

  it.each([
    ['invented text', item('D1', 'The tenant never paid anything')],
    ['text of another document', item('D2', 'The tenant paid the March rent')],
    ['an excerpt too short to prove anything', item('D1', 'the tenant')],
    ['an unknown document', item('D9', 'The tenant paid the March rent')],
  ])('should drop %s', (_name, evidence) => {
    expect(toSuggestions(output([evidence]), CLAIMS, DOCS)).toEqual({
      suggestions: [],
      dropped: 1,
    });
  });

  it('should drop an unknown claim, a second excerpt of one document and repeated missing items', () => {
    const good = item('D1', 'The tenant paid the March rent');
    expect(toSuggestions(output([good], ['A receipt'], 'C7'), CLAIMS, DOCS)).toEqual({
      suggestions: [],
      dropped: 1,
    });
    const twice = toSuggestions(output([good, good], ['A receipt', 'A receipt']), CLAIMS, DOCS);
    expect(twice.dropped).toBe(1);
    expect(twice.suggestions).toEqual([
      expect.objectContaining({ kind: 'SUPPORT' }),
      { kind: 'MISSING', claimId: 'claim-1', rationale: 'A receipt' },
    ]);
  });
});
