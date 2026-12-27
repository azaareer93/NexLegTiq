import { Injectable } from '@nestjs/common';

import { TRANSCRIPTION_FEATURE } from './transcription-job';
import { AppException } from '../../../common/errors/app.exception';
import { PrismaService } from '../../../database/prisma.service';
import { AiAccess } from '../../ai/ai-access';
import { AiFinalException } from '../../ai/ai-providers';

/**
 * May this office transcribe now (D-298)? In order: a speech provider is configured (AI-001); the office has AI on
 * (AI-005); the plan includes AI and transcription (AUTH-102); the office opted in to transcription (AI-005 — off by
 * default: the audio goes to the provider unredacted). Checked before the job is queued and again by the worker.
 */
@Injectable()
export class TranscriptionAccess {
  constructor(
    private readonly ai: AiAccess,
    private readonly prisma: PrismaService,
  ) {}

  async assertEnabled(): Promise<void> {
    await this.ai.assertEnabled({ speech: true, feature: TRANSCRIPTION_FEATURE });
    const settings = await this.prisma.db.officeSettings.findFirst({
      select: { enableTranscription: true },
    });
    if (settings?.enableTranscription !== true) {
      throw new AiFinalException('AI-005', 'Transcription is not switched on for this office');
    }
  }

  /** The same checks as a yes or no (the voice note list's `canTranscribe`); only an expected refusal is a no. */
  async available(): Promise<boolean> {
    try {
      await this.assertEnabled();
      return true;
    } catch (error) {
      if (error instanceof AppException) return false;
      throw error;
    }
  }
}
