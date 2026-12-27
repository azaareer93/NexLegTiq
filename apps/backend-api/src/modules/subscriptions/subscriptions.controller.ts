import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OfficeSubscriptionSchema } from '@nexlegtiq/shared-contracts';
import type { OfficeSubscription } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { EntitlementsService } from './entitlements.service';
import type { RequestContext } from '../../common/context/request-context';
import { ApiZodResponse } from '../../common/openapi/api-zod.decorators';

/**
 * The office's plan, status and usage (api-conventions.md#offices, D-122). Every office user may read the plan and
 * status — the read-only banner depends on them; limits and usage (head count, storage) only `manage:subscription`
 * holders, who see them in Settings.
 */
@ApiTags('offices')
@ApiBearerAuth('JWT')
@Controller('offices/me/subscription')
export class SubscriptionsController {
  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  @Get()
  @ApiOperation({ summary: "The office's plan, limits, feature flags and usage" })
  @ApiZodResponse(HttpStatus.OK, OfficeSubscriptionSchema)
  async get(): Promise<OfficeSubscription> {
    const e = await this.entitlements.current();
    const status = {
      plan: e.plan,
      status: e.status,
      readOnly: e.readOnly,
      deletionScheduledFor: e.deletionScheduledFor?.toISOString() ?? null,
      periodEnd: e.periodEnd?.toISOString() ?? null,
      trialEndsAt: e.trialEndsAt?.toISOString() ?? null,
      features: e.features,
    };
    if (!this.cls.get('permissions')?.includes('manage:subscription')) {
      return { ...status, limits: null, usage: null };
    }
    const [users, storageMb, ai, contractAnalyses, caseQuestions, transcription] =
      await Promise.all([
        this.entitlements.activeUsers(),
        this.entitlements.storageMb(),
        this.entitlements.aiUsage(),
        this.entitlements.aiCallsThisMonth(undefined, 'CONTRACT_ANALYSIS'),
        this.entitlements.aiCallsThisMonth(undefined, 'CASE_QA'),
        this.entitlements.transcriptionUsage(),
      ]);
    return {
      ...status,
      limits: {
        users: e.maxUsers,
        storageMb: e.storageQuotaMb,
        aiMonthly: e.aiQuotaMonthly,
        contractAnalysesMonthly: e.contractAnalysesMonthly,
        caseQuestionsMonthly: e.caseQuestionsMonthly,
        transcriptionMinutesMonthly: e.transcriptionMinutesMonthly,
      },
      usage: {
        users,
        storageMb,
        aiThisMonth: ai.used,
        contractAnalysesThisMonth: contractAnalyses,
        caseQuestionsThisMonth: caseQuestions,
        transcriptionMinutesThisMonth: transcription.used,
        aiResetsAt: ai.resetsAt,
      },
    };
  }
}
