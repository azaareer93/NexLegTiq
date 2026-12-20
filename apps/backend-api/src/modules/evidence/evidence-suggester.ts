import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { MAX_FILE_CLAIMS } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { EVIDENCE_FEATURE, EVIDENCE_JOB, EvidenceFieldsSchema } from './evidence-job';
import { toSuggestions } from './evidence-output';
import type { ClaimRef, DocumentRef, NewSuggestion } from './evidence-output';
import { EvidencePassages } from './evidence-passages';
import type { RequestContext } from '../../common/context/request-context';
import {
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { AiExecutor, BaseAiService } from '../ai/ai-executor';
import type { AiResult } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import type { AiJobContext } from '../ai/ai-job-registry';
import {
  EVIDENCE_SUGGESTIONS_V1,
  EvidenceOutputSchema,
} from '../ai/prompts/evidence-suggestions.v1';
import type { EvidenceOutput } from '../ai/prompts/evidence-suggestions.v1';
import { fileRedactionContext } from '../ai-summaries/redaction-context';

/**
 * Runs the `evidence-suggestions` job (D-281) in the job's office: the file's claims and the documents listed in the job
 * (those its creator could see), each with its newest summary of the current version and its passages
 * (`EvidencePassages`), go to the model in one call (feature `EVIDENCE`: counted once against the quota). Only supports
 * whose excerpt is found in the document survive (`toSuggestions`). The file's PROPOSED rows are then replaced; decided
 * ones stay, and a claim–document pair already decided is not proposed again.
 */
@Injectable()
export class EvidenceSuggester extends BaseAiService implements OnModuleInit {
  constructor(
    executor: AiExecutor,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly registry: AiJobRegistry,
    private readonly passages: EvidencePassages,
    private readonly cls: ClsService<RequestContext>,
  ) {
    super(executor);
  }

  onModuleInit(): void {
    this.registry.register(EVIDENCE_JOB, (data, context) => this.run(data, context));
  }

  async run(
    data: Record<string, unknown>,
    context: AiJobContext,
  ): Promise<Record<string, unknown>> {
    const { fileId, language, documentIds } = EvidenceFieldsSchema.parse(data);
    const db = this.prisma.db;
    const file = await db.legalFile.findFirst({
      where: { id: fileId, deletedAt: null },
      select: { id: true },
    });
    if (!file) throw new ResourceNotFoundException();
    const claims = await db.fileClaim.findMany({
      where: { fileId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_FILE_CLAIMS,
      select: { id: true, kind: true, text: true },
    });
    if (claims.length === 0) return { suggestions: 0 };
    const documents = await this.readable(fileId, documentIds);
    if (documents.length === 0) {
      throw new BusinessRuleException('BIZ-020', 'No document of the file has text to read');
    }
    const claimRefs: ClaimRef[] = claims.map((claim, i) => ({ ref: `C${i + 1}`, id: claim.id }));
    const docRefs: DocumentRef[] = documents.map((doc, i) => ({ ...doc, ref: `D${i + 1}` }));
    const result = await this.ask(fileId, language, claims, documents, docRefs, context);
    const { suggestions, dropped } = toSuggestions(result.value, claimRefs, docRefs);
    const stored = await this.store(fileId, language, suggestions, result, context);
    return { suggestions: stored, dropped };
  }

  /** The listed documents still live and READY in the file, with their current version's text (non-blank). */
  private async readable(fileId: string, ids: readonly string[]) {
    const db = this.prisma.db;
    const documents = await db.document.findMany({
      where: { id: { in: [...ids] }, fileId, deletedAt: null, status: 'READY' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true, currentVersion: true },
    });
    if (documents.length === 0) return [];
    const texts = await db.documentText.findMany({
      where: { OR: documents.map((d) => ({ documentId: d.id, versionNumber: d.currentVersion })) },
      select: { documentId: true, text: true },
    });
    const textOf = new Map(texts.map((t) => [t.documentId, t.text]));
    return documents.flatMap((d) => {
      const text = textOf.get(d.id) ?? '';
      return text.trim() ? [{ id: d.id, name: d.name, versionNumber: d.currentVersion, text }] : [];
    });
  }

  private async ask(
    fileId: string,
    language: 'AR' | 'EN',
    claims: readonly { kind: string; text: string }[],
    documents: readonly { id: string; name: string; versionNumber: number; text: string }[],
    docRefs: readonly DocumentRef[],
    { userId, signal }: AiJobContext,
  ): Promise<AiResult<EvidenceOutput>> {
    const redactionContext = await fileRedactionContext(this.prisma.db, fileId);
    const summaries = await this.prisma.db.aiSummary.findMany({
      where: {
        sourceType: 'DOCUMENT',
        OR: documents.map((d) => ({ sourceId: d.id, versionNumber: d.versionNumber })),
      },
      orderBy: [{ regeneration: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['sourceId'],
      select: { sourceId: true, summary: true },
    });
    const summaryOf = new Map(summaries.map((s) => [s.sourceId, s.summary]));
    const passages = await this.passages.select(
      documents,
      claims.map((c) => c.text),
      redactionContext,
      signal,
    );
    const material = {
      claims: claims.map((c, i) => ({ ref: `C${i + 1}`, kind: c.kind, text: c.text })),
      documents: docRefs.map((d, i) => ({
        ref: d.ref,
        name: documents[i]?.name ?? '',
        summary: summaryOf.get(d.id) ?? null,
        passages: passages.get(d.id) ?? [],
      })),
    };
    return this.execute({
      feature: EVIDENCE_FEATURE,
      prompt: EVIDENCE_SUGGESTIONS_V1.build(language === 'EN' ? 'en' : 'ar', material),
      schema: EvidenceOutputSchema,
      redactionContext,
      userId,
      signal,
    });
  }

  /** Replaces the file's PROPOSED rows; claims deleted meanwhile and pairs already decided are skipped. */
  private store(
    fileId: string,
    language: 'AR' | 'EN',
    suggestions: readonly NewSuggestion[],
    { provider, model, promptVersion }: AiResult<EvidenceOutput>,
    { aiJobId }: AiJobContext,
  ): Promise<number> {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of evidence suggestions');
    return this.uow.run(async (tx) => {
      // Serialises runs on one file (and waits for claim writes, which lock it too).
      const [live] = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM legal_files WHERE id = ${fileId}::uuid AND office_id = ${officeId}::uuid
          AND deleted_at IS NULL FOR NO KEY UPDATE`;
      if (!live) return 0;
      const claimIds = new Set(
        (await tx.fileClaim.findMany({ where: { fileId }, select: { id: true } })).map((c) => c.id),
      );
      const decided = new Set(
        (
          await tx.evidenceSuggestion.findMany({
            where: { fileId, kind: 'SUPPORT', status: { not: 'PROPOSED' } },
            select: { claimId: true, documentId: true },
          })
        ).map((row) => `${row.claimId}:${row.documentId}`),
      );
      await tx.evidenceSuggestion.deleteMany({ where: { fileId, status: 'PROPOSED' } });
      const rows = suggestions.filter(
        (s) =>
          claimIds.has(s.claimId) &&
          !(s.kind === 'SUPPORT' && decided.has(`${s.claimId}:${s.documentId}`)),
      );
      await tx.evidenceSuggestion.createMany({
        data: rows.map((s) => ({
          ...s,
          officeId,
          fileId,
          language,
          provider,
          model,
          promptVersion,
          aiJobId,
        })),
      });
      return rows.length;
    });
  }
}
