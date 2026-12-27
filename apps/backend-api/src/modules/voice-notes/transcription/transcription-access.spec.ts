import { TranscriptionAccess } from './transcription-access';
import type { PrismaService } from '../../../database/prisma.service';
import type { AiAccess } from '../../ai/ai-access';
import { AiFinalException } from '../../ai/ai-providers';

function setup(settings: { enableTranscription: boolean } | null = { enableTranscription: true }) {
  const ai = { assertEnabled: jest.fn().mockResolvedValue(undefined) };
  const findFirst = jest.fn().mockResolvedValue(settings);
  const access = new TranscriptionAccess(
    ai as unknown as AiAccess,
    { db: { officeSettings: { findFirst } } } as unknown as PrismaService,
  );
  return { access, ai, findFirst };
}

describe('TranscriptionAccess (D-298)', () => {
  it('should check the speech provider and plan first, then the office opt-in', async () => {
    const { access, ai } = setup();
    await expect(access.assertEnabled()).resolves.toBeUndefined();
    expect(ai.assertEnabled).toHaveBeenCalledWith({ speech: true, feature: 'TRANSCRIPTION' });
    await expect(access.available()).resolves.toBe(true);
  });

  it('should refuse an office that has not switched transcription on (off by default)', async () => {
    for (const settings of [{ enableTranscription: false }, null]) {
      const { access } = setup(settings);
      await expect(access.assertEnabled()).rejects.toMatchObject({ code: 'AI-005' });
      await expect(access.available()).resolves.toBe(false);
    }
  });

  it('should read the office only once AI itself is available', async () => {
    const { access, ai, findFirst } = setup();
    ai.assertEnabled.mockRejectedValue(new AiFinalException('AI-001', 'No AI provider'));
    await expect(access.assertEnabled()).rejects.toMatchObject({ code: 'AI-001' });
    await expect(access.available()).resolves.toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('should let an unexpected error through rather than hide it as a no', async () => {
    const { access, findFirst } = setup();
    findFirst.mockRejectedValue(new Error('database down'));
    await expect(access.available()).rejects.toThrow('database down');
  });
});
