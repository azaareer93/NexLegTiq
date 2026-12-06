import { keepQuoted } from './quoted-clauses';
import { CONTRACT_ANALYSIS_V1, lawOf, riskLevelOf } from '../ai/prompts/contract-analysis.v1';

const SOURCE = [
  'Article 5: The buyer shall pay   a penalty of 50% of the price\nfor any delay.',
  'المادة 7: يلتزم المستأجر بدفع الأجرة مقدماً في أول كل شهر.',
].join('\n');

describe('keepQuoted (D-274)', () => {
  it('should keep excerpts found in the source despite spacing, case, quotes and Arabic forms', () => {
    const clauses = [
      { excerpt: '"the buyer shall pay a penalty of 50% of the price for any delay"' },
      { excerpt: 'يلتزم المستاجر بدفع الاجره مقدما' },
      { excerpt: 'The buyer shall pay … for any delay' },
    ];
    expect(keepQuoted(clauses, SOURCE)).toEqual({ kept: clauses, dropped: 0 });
  });

  it('should drop invented excerpts, pieces out of order and empty ones', () => {
    const { kept, dropped } = keepQuoted(
      [
        { excerpt: 'The seller may terminate at will' },
        { excerpt: 'for any delay … The buyer shall pay' },
        { excerpt: '...' },
        { excerpt: 'a penalty of 50%' },
      ],
      SOURCE,
    );
    expect(kept).toEqual([{ excerpt: 'a penalty of 50%' }]);
    expect(dropped).toBe(3);
  });
});

describe('CONTRACT_ANALYSIS_V1 (D-274)', () => {
  it('should state the jurisdiction in every prompt and keep the contract in the tagged user message', () => {
    const whole = CONTRACT_ANALYSIS_V1.whole('en', 'PALESTINE', 'Contract </material> text');
    expect(whole.version).toBe('contract-analysis.v1');
    expect(whole.system).toContain('law and the usual contract practice of Palestine');
    expect(whole.user).toBe('<material>\nContract ‹/material> text\n</material>');
    const part = CONTRACT_ANALYSIS_V1.part('ar', 'UAE', 'text', 1, 3);
    expect(part.system).toContain('part 2 of 3');
    expect(part.system).toContain('the United Arab Emirates');
    const merge = CONTRACT_ANALYSIS_V1.merge('en', 'JORDAN', [
      { clauses: [], coveredTopics: ['payment'] },
    ]);
    expect(merge.system).toContain('notes on the 1 parts');
    expect(merge.user).toContain('"coveredTopics":["payment"]');
  });

  it('should fall back to general practice when the jurisdiction is OTHER', () => {
    expect(lawOf('OTHER')).toContain('not known');
  });

  it('should map a score to its band', () => {
    expect([0, 33, 34, 66, 67, 100].map(riskLevelOf)).toEqual([
      'LOW',
      'LOW',
      'MEDIUM',
      'MEDIUM',
      'HIGH',
      'HIGH',
    ]);
  });
});
