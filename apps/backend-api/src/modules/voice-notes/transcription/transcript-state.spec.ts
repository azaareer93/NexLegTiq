import { mayTranscribe } from './transcript-state';
import { STALE_TRANSCRIPTION_MS } from './transcription-job';

describe('mayTranscribe (D-298)', () => {
  const now = Date.parse('2026-12-27T10:00:00Z');
  const note = {
    status: 'READY' as const,
    isConfidential: false,
    transcriptStatus: 'NONE' as const,
    updatedAt: new Date(now),
  };

  it('should allow a clean note with no transcript, or one that failed', () => {
    expect(mayTranscribe(note, now)).toBe(true);
    expect(mayTranscribe({ ...note, transcriptStatus: 'FAILED' }, now)).toBe(true);
  });

  it('should refuse a note not scanned clean, a confidential one, and one already transcribed', () => {
    expect(mayTranscribe({ ...note, status: 'SCANNING' }, now)).toBe(false);
    expect(mayTranscribe({ ...note, status: 'QUARANTINED' }, now)).toBe(false);
    expect(mayTranscribe({ ...note, isConfidential: true }, now)).toBe(false);
    expect(mayTranscribe({ ...note, transcriptStatus: 'DONE' }, now)).toBe(false);
  });

  it('should wait for a running transcription, and allow it again once its job is lost', () => {
    const pending = { ...note, transcriptStatus: 'PENDING' as const };
    expect(mayTranscribe(pending, now)).toBe(false);
    expect(
      mayTranscribe({ ...pending, updatedAt: new Date(now - STALE_TRANSCRIPTION_MS) }, now),
    ).toBe(false);
    expect(
      mayTranscribe({ ...pending, updatedAt: new Date(now - STALE_TRANSCRIPTION_MS - 1) }, now),
    ).toBe(true);
    expect(mayTranscribe({ ...note, updatedAt: new Date(0) })).toBe(true);
  });
});
