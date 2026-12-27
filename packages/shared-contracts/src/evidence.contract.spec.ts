import {
  CreateEvidenceSuggestionsSchema,
  CreateFileClaimSchema,
  DecideEvidenceSuggestionSchema,
  EvidenceSuggestionSchema,
  UpdateFileClaimSchema,
} from './evidence.contract.js';

const ID = '01920000-0000-7000-8000-000000000001';

describe('evidence suggestion contracts (D-281)', () => {
  it('should take a claim or a defence as trimmed plain text, never empty or with bidi overrides', () => {
    expect(
      CreateFileClaimSchema.parse({ kind: 'CLAIM', text: '  The rent was not paid  ' }),
    ).toEqual({
      kind: 'CLAIM',
      text: 'The rent was not paid',
    });
    expect(CreateFileClaimSchema.safeParse({ kind: 'DEFENSE', text: '   ' }).success).toBe(false);
    expect(CreateFileClaimSchema.safeParse({ kind: 'CLAIM', text: 'a‮b' }).success).toBe(false);
    expect(CreateFileClaimSchema.safeParse({ kind: 'OTHER', text: 'x' }).success).toBe(false);
    expect(UpdateFileClaimSchema.parse({})).toEqual({});
  });

  it('should ask in Arabic or English and decide by accepting or rejecting only', () => {
    expect(CreateEvidenceSuggestionsSchema.safeParse({ language: 'FR' }).success).toBe(false);
    expect(DecideEvidenceSuggestionSchema.safeParse({ status: 'PROPOSED' }).success).toBe(false);
    expect(DecideEvidenceSuggestionSchema.parse({ status: 'ACCEPTED' })).toEqual({
      status: 'ACCEPTED',
    });
  });

  it('should describe a missing-evidence item without a document', () => {
    expect(
      EvidenceSuggestionSchema.safeParse({
        id: ID,
        claimId: ID,
        kind: 'MISSING',
        document: null,
        excerpt: null,
        strength: null,
        rationale: 'A receipt for the March rent',
        status: 'PROPOSED',
        language: 'EN',
        model: 'fake-1',
        decidedById: null,
        decidedAt: null,
        createdAt: '2026-12-20T10:00:00.000Z',
      }).success,
    ).toBe(true);
  });
});
