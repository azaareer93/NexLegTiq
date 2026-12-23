import { AskCaseQuestionSchema } from './case-question.contract.js';

describe('AskCaseQuestionSchema (D-290)', () => {
  it('should take a trimmed question of up to 1,000 characters in Arabic or English', () => {
    expect(AskCaseQuestionSchema.parse({ question: ' متى وُقّع العقد؟ ', language: 'AR' })).toEqual(
      {
        question: 'متى وُقّع العقد؟',
        language: 'AR',
      },
    );
    for (const body of [
      { question: '  ', language: 'AR' },
      { question: 'x'.repeat(1001), language: 'EN' },
      { question: 'a\u202Eb', language: 'EN' },
      { question: 'When?', language: 'FR' },
    ]) {
      expect(AskCaseQuestionSchema.safeParse(body).success).toBe(false);
    }
  });
});
