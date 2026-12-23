import { findQuote, verifyAnswer } from './verify-answer';
import type { Passage } from './verify-answer';

const LEASE =
  'Lease signed on 1 January 2025.\nThe monthly rent is 3,000 shekels, due on the first day.';
const LETTER = 'وصل الإِشعارُ إلى المستأجر أحمد  التجريبي\nفي ٥ آذار ٢٠٢٥ وتسلّمه بيده.';

const passage = (ref: string, text: string, start = 0): Passage => ({
  ref,
  document: { id: `doc-${ref}`, name: `Document ${ref}`, versionNumber: 2 },
  chunkIndex: 3,
  start,
  text,
});
const PASSAGES = [passage('P1', LEASE, 3_200), passage('P2', LETTER)];
const output = (answer: string, ...citations: [string, string][]) => ({
  found: true,
  answer,
  citations: citations.map(([p, quote]) => ({ passage: p, quote })),
});

describe('findQuote', () => {
  it('should find a quote whatever its case, spacing and quote marks, and give offsets of the source', () => {
    const found = findQuote(LEASE, '“the MONTHLY  rent is 3,000 shekels”');
    expect(LEASE.slice(found?.start, found?.end)).toBe('The monthly rent is 3,000 shekels');
    // Over the line break the model was not shown.
    expect(findQuote(LEASE, '1 January 2025. The monthly rent')).not.toBeNull();
  });

  it('should find an Arabic quote written with other letter forms and without marks', () => {
    const found = findQuote(LETTER, 'وصل الاشعار الى المستاجر احمد التجريبي في ٥ اذار');
    expect(LETTER.slice(found?.start, found?.end)).toBe(
      'وصل الإِشعارُ إلى المستأجر أحمد  التجريبي\nفي ٥ آذار',
    );
  });

  it('should cut whole letters: compatibility forms, combining marks and bidi marks', () => {
    // A lam-alef ligature is two letters once folded; é is e and a mark.
    const source = '\u200Fالـ\uFEFB\u0650 جواب cafe\u0301 noir\u200E end';
    const found = findQuote(source, 'لا جواب café noir');
    expect(source.slice(found?.start, found?.end)).toBe('\uFEFB\u0650 جواب cafe\u0301 noir');
  });

  it('should refuse a quote that is absent, too short, stitched with an ellipsis or empty', () => {
    for (const quote of [
      'The monthly rent is 4,000 shekels',
      'The monthly',
      'Lease signed … 3,000 shekels',
      '',
    ]) {
      expect(findQuote(LEASE, quote)).toBeNull();
    }
  });
});

describe('verifyAnswer (D-290)', () => {
  it('should number the citations, point them into the version text and quote the source itself', () => {
    const result = verifyAnswer(
      output(
        'The rent is 3,000 shekels [p1]. The notice was received [P2, P1].',
        ['P1', 'the monthly rent is 3,000 SHEKELS'],
        ['p2', 'وتسلمه بيده.'],
      ),
      PASSAGES,
    );
    expect(result).toEqual({
      status: 'VERIFIED',
      answer: 'The rent is 3,000 shekels [1]. The notice was received [2][1].',
      dropped: 0,
      citations: [
        {
          number: 1,
          document: { id: 'doc-P1', name: 'Document P1', versionNumber: 2 },
          chunkIndex: 3,
          quote: 'The monthly rent is 3,000 shekels',
          start: 3_200 + LEASE.indexOf('The monthly'),
          end: 3_200 + LEASE.indexOf(', due'),
        },
        expect.objectContaining({ number: 2, quote: 'وتسلّمه بيده.' }),
      ],
    });
  });

  it('should remove an invented quote and an unknown passage with their markers, as partially verified', () => {
    const result = verifyAnswer(
      output(
        'The rent is 3,000 shekels [P1]. It was forgiven [P2]. It was doubled [P9]؛ نعم.',
        ['P1', 'The monthly rent is 3,000 shekels'],
        ['P2', 'The landlord forgave the whole debt'],
        ['P9', 'The monthly rent is 3,000 shekels'],
      ),
      PASSAGES,
    );
    expect(result.status).toBe('PARTIALLY_VERIFIED');
    expect(result.answer).toBe(
      'The rent is 3,000 shekels [1]. It was forgiven. It was doubled؛ نعم.',
    );
    expect(result.citations.map((c) => c.document.id)).toEqual(['doc-P1']);
  });

  it('should refuse a quote of another passage than the one named', () => {
    expect(
      verifyAnswer(output('Yes [P2].', ['P2', 'The monthly rent is 3,000 shekels']), PASSAGES),
    ).toMatchObject({ status: 'NOT_FOUND', answer: null, citations: [], dropped: 2 });
  });

  it('should mark an answer that names a passage without quoting it as partially verified', () => {
    const result = verifyAnswer(
      output('A [P1]. B [P2].', ['P1', 'The monthly rent is 3,000 shekels']),
      PASSAGES,
    );
    expect(result).toMatchObject({ status: 'PARTIALLY_VERIFIED', answer: 'A [1]. B.' });
  });

  it('should give no answer when the model found none, wrote nothing or cites nothing', () => {
    const cited: [string, string] = ['P1', 'The monthly rent is 3,000 shekels'];
    for (const said of [
      { ...output('A guess [P1].', cited), found: false },
      output('', cited),
      output('A guess without a source.'),
    ]) {
      expect(verifyAnswer(said, PASSAGES)).toMatchObject({ status: 'NOT_FOUND', answer: null });
    }
  });

  it('should not let a number the model wrote in brackets pass for a citation', () => {
    const result = verifyAnswer(
      output('See [1] and [2025] [P1].', ['P1', 'The monthly rent is 3,000 shekels']),
      PASSAGES,
    );
    expect(result.answer).toBe('See (1) and (2025) [1].');
  });
});
