import { UploadVoiceNoteFieldsSchema } from './voice-note.contract.js';

describe('UploadVoiceNoteFieldsSchema (D-291)', () => {
  it('should read multipart text fields, all optional', () => {
    expect(UploadVoiceNoteFieldsSchema.parse({})).toEqual({});
    expect(
      UploadVoiceNoteFieldsSchema.parse({ isConfidential: 'true', durationSeconds: '42' }),
    ).toEqual({ isConfidential: true, durationSeconds: 42 });
  });

  it.each(['0', '-1', '1.5', '86401', 'long', 'Infinity'])(
    'should refuse a duration of %s',
    (durationSeconds) => {
      expect(UploadVoiceNoteFieldsSchema.safeParse({ durationSeconds }).success).toBe(false);
    },
  );
});
