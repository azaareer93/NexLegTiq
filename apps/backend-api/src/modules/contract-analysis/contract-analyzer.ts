import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import type { Jurisdiction } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';

import {
  ANALYZE_CONTRACT_JOB,
  AnalyzeContractFieldsSchema,
  CONTRACT_ANALYSIS_FEATURE,
} from './contract-analysis-job';
import { keepQuoted } from './quoted-clauses';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { isPrismaError } from '../../common/errors/prisma-error';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { AiAccess } from '../ai/ai-access';
import { AiExecutor, BaseAiService } from '../ai/ai-executor';
import type { AiResult } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import type { AiJobContext } from '../ai/ai-job-registry';
import {
  CONTRACT_ANALYSIS_V1,
  ContractAnalysisOutputSchema,
  ContractPartNotesSchema,
  riskLevelOf,
} from '../ai/prompts/contract-analysis.v1';
import type { ContractAnalysisOutput, ContractPartNotes } from '../ai/prompts/contract-analysis.v1';
import { fileRedactionContext } from '../ai-summaries/redaction-context';
import { MAX_PARTS, splitText } from '../ai-summaries/split-text';

interface Target {
  readonly documentId: string;
  readonly fileId: string;
  readonly versionNumber: number;
  readonly language: 'AR' | 'EN';
  readonly jurisdiction: Jurisdiction;
  readonly force: boolean;
}

/** Parts read at the same time, as for summaries (D-148). */
const PARALLEL_PARTS = 4;

/**
 * Analyses the contract version asked for against its file's jurisdiction (D-282), like a document summary (D-148): read
 * whole when it fits one part, else part by part (four at a time, the first part counted, the rest and the merge
 * `partial`) and the notes merged. Clauses whose excerpt is not in the text are dropped and counted. An analysis of
 * that version and language under the current prompt is reused instead of paying again.
 */
@Injectable()
export class ContractAnalyzer extends BaseAiService implements OnModuleInit {
  constructor(
    executor: AiExecutor,
    private readonly access: AiAccess,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly registry: AiJobRegistry,
    private readonly cls: ClsService<RequestContext>,
  ) {
    super(executor);
  }

  onModuleInit(): void {
    this.registry.register(ANALYZE_CONTRACT_JOB, (data, context) => this.run(data, context));
  }

  async run(
    data: Record<string, unknown>,
    context: AiJobContext,
  ): Promise<Record<string, unknown>> {
    const { documentId, versionNumber, language, force } = AnalyzeContractFieldsSchema.parse(data);
    const document = await this.prisma.db.document.findFirst({
      where: { id: documentId, deletedAt: null },
      select: { fileId: true, currentVersion: true, file: { select: { jurisdiction: true } } },
    });
    if (!document) throw new ResourceNotFoundException();
    if (document.currentVersion !== versionNumber) return { superseded: 1 };
    const existing = await this.find(documentId, versionNumber, language, {
      // A forced job only reuses its own result (a retry after the row was stored), never an older analysis.
      ...(force ? { aiJobId: context.aiJobId } : {}),
    });
    if (existing) return { analysisId: existing.id };
    const stored = await this.prisma.db.documentText.findFirst({
      where: { documentId, versionNumber },
      select: { text: true },
    });
    const text = stored?.text.trim() ?? '';
    if (!text) throw new BusinessRuleException('BIZ-020', 'The document has no text to analyse');
    // shortcut: past MAX_PARTS (~200 pages) only the first parts are read (chunks = MAX_PARTS), so a clause in the tail
    // may be reported missing; add a `truncated` flag when the UI shows it.
    const parts = splitText(text).slice(0, MAX_PARTS);
    const target: Target = {
      documentId,
      fileId: document.fileId,
      versionNumber,
      language,
      jurisdiction: document.file.jurisdiction,
      force: force === true,
    };
    const result = await this.analyse(parts, target, context);
    const { kept, dropped } = keepQuoted(result.value.clauses, text);
    const analysisId = await this.store(
      target,
      parts.length,
      { ...result, value: { ...result.value, clauses: kept } },
      dropped,
      context,
    );
    return { analysisId, droppedClauses: dropped };
  }

  private find(
    documentId: string,
    versionNumber: number,
    language: 'AR' | 'EN',
    extra: { aiJobId?: string } = {},
  ) {
    return this.prisma.db.contractAnalysis.findFirst({
      where: {
        documentId,
        versionNumber,
        language,
        promptVersion: CONTRACT_ANALYSIS_V1.version,
        ...extra,
      },
      orderBy: [{ regeneration: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
  }

  private async analyse(
    parts: readonly string[],
    { documentId, fileId, versionNumber, language, jurisdiction, force }: Target,
    { userId, signal, aiJobId }: AiJobContext,
  ): Promise<AiResult<ContractAnalysisOutput>> {
    const lang = language === 'EN' ? 'en' : 'ar';
    const base = {
      feature: CONTRACT_ANALYSIS_FEATURE,
      redactionContext: await fileRedactionContext(this.prisma.db, fileId),
      userId,
      signal,
    };
    const [only] = parts;
    if (parts.length === 1 && only !== undefined) {
      return this.execute({
        ...base,
        prompt: CONTRACT_ANALYSIS_V1.whole(lang, jurisdiction, only),
        schema: ContractAnalysisOutputSchema,
      });
    }
    // Checked once for the whole analysis: only the first part counts.
    await this.access.assertQuota(CONTRACT_ANALYSIS_FEATURE);
    const notes: ContractPartNotes[] = [];
    for (let start = 0; start < parts.length; start += PARALLEL_PARTS) {
      const round = parts.slice(start, start + PARALLEL_PARTS).map((part, offset) =>
        this.execute({
          ...base,
          partial: start + offset > 0,
          // A re-analysis never reads notes cached by earlier jobs; its own retries still share its notes.
          cacheKey: [
            documentId,
            `v${versionNumber}`,
            language,
            jurisdiction,
            ...(force ? [`job-${aiJobId}`] : []),
            `${start + offset}/${parts.length}`,
          ],
          prompt: CONTRACT_ANALYSIS_V1.part(lang, jurisdiction, part, start + offset, parts.length),
          schema: ContractPartNotesSchema,
        }),
      );
      notes.push(...(await Promise.all(round)).map((answer) => answer.value));
    }
    return this.execute({
      ...base,
      partial: true,
      prompt: CONTRACT_ANALYSIS_V1.merge(lang, jurisdiction, notes),
      schema: ContractAnalysisOutputSchema,
    });
  }

  private async store(
    target: Target,
    chunks: number,
    result: AiResult<ContractAnalysisOutput>,
    droppedClauses: number,
    { aiJobId, userId }: AiJobContext,
  ): Promise<string> {
    const { documentId, versionNumber, language } = target;
    const { value, provider, model, promptVersion } = result;
    try {
      return await this.uow.run(async (tx) => {
        const regeneration = target.force
          ? ((
              await tx.contractAnalysis.aggregate({
                _max: { regeneration: true },
                where: { documentId, versionNumber, language, promptVersion },
              })
            )._max.regeneration ?? -1) + 1
          : 0;
        const row = await tx.contractAnalysis.create({
          data: {
            officeId: this.officeId(),
            documentId,
            fileId: target.fileId,
            versionNumber,
            language,
            jurisdiction: target.jurisdiction,
            ...value,
            riskLevel: riskLevelOf(value.riskScore),
            droppedClauses,
            provider,
            model,
            promptVersion,
            chunks,
            regeneration,
            aiJobId,
            createdById: userId,
          },
          select: { id: true },
        });
        return row.id;
      });
    } catch (error) {
      // A racing job stored the same analysis first (unique per version, language, prompt and regeneration): keep it.
      if (!(isPrismaError(error) && error.code === 'P2002')) throw error;
      const stored = await this.find(documentId, versionNumber, language);
      if (!stored) throw error;
      return stored.id;
    }
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of a contract analysis');
    return officeId;
  }
}
