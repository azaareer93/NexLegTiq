import {
  CreateDocumentTemplateSchema,
  DocumentTemplateQuerySchema,
  MERGE_FIELD_PATHS,
  mergeFieldProblems,
  UpdateDocumentTemplateSchema,
} from './document-template.contract.js';

const valid = {
  nameAr: 'اتفاقية عدم إفصاح',
  category: 'NDA',
  language: 'AR',
  body: '<p>بين {{office.name}} و{{ client.fullName }} بتاريخ {{today}}</p>',
};

describe('mergeFieldProblems', () => {
  it('should accept every catalogue path, with or without spaces inside the braces', () => {
    expect(mergeFieldProblems(MERGE_FIELD_PATHS.map((path) => `{{ ${path} }}`).join(' '))).toEqual({
      unknown: [],
      malformed: false,
    });
    expect(MERGE_FIELD_PATHS).toContain('parties[DEFENDANT].nationalId');
  });

  it('should name each unknown field once', () => {
    expect(
      mergeFieldProblems('{{client.salary}} {{client.salary}} {{parties[JUDGE].name}} {{client}}'),
    ).toEqual({ unknown: ['client.salary', 'parties[JUDGE].name', 'client'], malformed: false });
  });

  it('should report at most 20 unknown fields', () => {
    const body = Array.from({ length: 50 }, (_, i) => `{{x.f${i}}}`).join('');
    expect(mergeFieldProblems(body).unknown).toHaveLength(20);
  });

  it('should flag stray braces as malformed', () => {
    expect(mergeFieldProblems('{{client.fullName').malformed).toBe(true);
    expect(mergeFieldProblems('client.fullName}}').malformed).toBe(true);
    expect(mergeFieldProblems('no fields at all').malformed).toBe(false);
  });
});

describe('CreateDocumentTemplateSchema', () => {
  it('should accept a template with known fields', () => {
    expect(CreateDocumentTemplateSchema.safeParse(valid).success).toBe(true);
  });

  it('should reject an unknown field with its name in the issue params', () => {
    const result = CreateDocumentTemplateSchema.safeParse({ ...valid, body: '{{client.salary}}' });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['body'],
        message: 'validation.unknownMergeField',
        params: { field: 'client.salary' },
      }),
    ]);
  });

  it('should reject an unknown category or language', () => {
    expect(CreateDocumentTemplateSchema.safeParse({ ...valid, category: 'LEASE' }).success).toBe(
      false,
    );
    expect(CreateDocumentTemplateSchema.safeParse({ ...valid, language: 'FR' }).success).toBe(
      false,
    );
  });
});

describe('UpdateDocumentTemplateSchema', () => {
  it('should refuse an empty body and allow clearing the country', () => {
    expect(UpdateDocumentTemplateSchema.safeParse({}).success).toBe(false);
    expect(UpdateDocumentTemplateSchema.safeParse({ country: null }).success).toBe(true);
  });
});

describe('DocumentTemplateQuerySchema', () => {
  it('should default the page and limit', () => {
    expect(DocumentTemplateQuerySchema.parse({ category: 'POA' })).toEqual({
      category: 'POA',
      page: 1,
      limit: 50,
    });
  });
});
