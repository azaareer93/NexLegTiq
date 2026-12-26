import {
  GenerateDocumentPreviewSchema,
  GenerateDocumentSchema,
  MergeOverridesSchema,
} from './generated-document.contract.js';

const templateId = '01920000-0000-7000-8000-000000000001';

describe('generated document contracts', () => {
  it('should accept overrides of known merge fields, trimmed, and default to none', () => {
    expect(
      MergeOverridesSchema.parse({
        'client.nationalId': ' 401234567 ',
        'parties[PLAINTIFF].name': 'x',
      }),
    ).toEqual({ 'client.nationalId': '401234567', 'parties[PLAINTIFF].name': 'x' });
    expect(GenerateDocumentPreviewSchema.parse({ templateId })).toEqual({
      templateId,
      overrides: {},
    });
  });

  it('should reject an unknown field by name, and an overlong value', () => {
    const unknown = MergeOverridesSchema.safeParse({ 'client.password': 'x' });
    expect(unknown.error?.issues[0]).toMatchObject({
      message: 'validation.unknownMergeField',
      path: ['client.password'],
    });
    expect(MergeOverridesSchema.safeParse({ today: 'x'.repeat(2001) }).success).toBe(false);
  });

  it('should require a known format to generate', () => {
    expect(GenerateDocumentSchema.safeParse({ templateId, format: 'DOCX' }).success).toBe(true);
    expect(GenerateDocumentSchema.safeParse({ templateId, format: 'ODT' }).success).toBe(false);
    expect(GenerateDocumentSchema.safeParse({ templateId: 'nope', format: 'PDF' }).success).toBe(
      false,
    );
  });
});
