import { Injectable } from '@nestjs/common';

import { AiFinalException, AiProviders } from './ai-providers';
import { SpeechProviders } from './speech-providers';
import { AppException } from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { EntitlementsService } from '../subscriptions/entitlements.service';

/**
 * May this office use AI now (D-130)? Checked before a job is queued and again before every provider call:
 * no provider configured → AI-001; the office switched AI off (`enableAi`) → AI-005; the plan has no AI → AUTH-102;
 * the month's quota used → AUTH-103.
 */
@Injectable()
export class AiAccess {
  constructor(
    private readonly providers: AiProviders,
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly speech: SpeechProviders,
  ) {}

  /** Everything, before work is queued. `feature`: the usage feature, for its plan flag and quota (D-297). */
  async assertAvailable(
    options: { research?: boolean; speech?: boolean; feature?: string } = {},
  ): Promise<void> {
    await this.assertEnabled(options);
    await this.assertQuota(options.feature);
  }

  /**
   * Configured, switched on by the office and in the plan — checked before the cache. A Phase 2 `feature` also needs its
   * own plan flag (AUTH-102, D-297).
   */
  async assertEnabled({
    research = false,
    embedding = false,
    speech = false,
    feature,
  }: {
    research?: boolean;
    embedding?: boolean;
    speech?: boolean;
    feature?: string;
  } = {}): Promise<void> {
    // Research (D-256), embeddings (D-271) and transcription (D-298) run on their own providers: the summary chain may
    // be off.
    const configured = research
      ? this.providers.researchConfigured
      : embedding
        ? this.providers.embeddingModel !== null
        : speech
          ? this.speech.configured
          : this.providers.configured;
    if (!configured) {
      throw new AiFinalException('AI-001', 'No AI provider is configured');
    }
    await this.assertOfficeAllows();
    await this.entitlements.assertAiFeature(feature);
  }

  /** The office's switch and plan alone: for reads that call no provider, whatever is configured (D-289). */
  async assertOfficeAllows(): Promise<void> {
    const settings = await this.prisma.db.officeSettings.findFirst({ select: { enableAi: true } });
    if (settings?.enableAi === false) {
      throw new AppException('AI-005', 'AI is disabled for this office');
    }
    await this.entitlements.assertFeature('ai');
  }

  /** Legal research is switched on for the platform (D-256): off → AI-001 before anything is queued. */
  assertResearch(): void {
    if (!this.providers.researchConfigured) {
      throw new AiFinalException('AI-001', 'Legal research is not enabled');
    }
  }

  /**
   * The month's quota — checked only before a provider call: a cached answer is free. A feature with a quota of its own
   * is counted against that quota (D-297).
   */
  assertQuota(feature?: string): Promise<void> {
    return this.entitlements.assertAiQuota(feature);
  }
}
