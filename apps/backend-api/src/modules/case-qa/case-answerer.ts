import { Injectable } from '@nestjs/common';
import type { OnModuleInit } from '@nestjs/common';
import { CaseAnswerSchema } from '@nexlegtiq/shared-contracts';
import type { OfficeId } from '@nexlegtiq/shared-types';
import { ClsService } from 'nestjs-cls';

import {
  answerKey,
  CASE_ANSWER_TTL_SECONDS,
  CASE_QA_FEATURE,
  CASE_QA_JOB,
  CaseQaFieldsSchema,
  questionContext,
} from './case-qa-job';
import type { StoredAnswer } from './case-qa-job';
import { verifyAnswer } from './verify-answer';
import type { Passage } from './verify-answer';
import type { RequestContext } from '../../common/context/request-context';
import { FieldCipher } from '../../common/crypto/field-cipher';
import {
  AppException,
  BusinessRuleException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { AiCache } from '../ai/ai-cache';
import { AiExecutor, BaseAiService } from '../ai/ai-executor';
import { AiJobRegistry } from '../ai/ai-job-registry';
import type { AiJobContext } from '../ai/ai-job-registry';
import { CASE_QA_V1, CaseQaOutputSchema } from '../ai/prompts/case-qa.v1';
import type { RedactionContext } from '../ai/redaction';
import { officeRedactionContext } from '../ai-research/legal-research';
import { fileRedactionContext } from '../ai-summaries/redaction-context';

/** Chunks read per question: ≈ 25,000 characters. */
export const TOP_K = 8;

interface ChunkRow {
  readonly documentId: string;
  readonly versionNumber: number;
  readonly chunkIndex: number;
  readonly start: number;
  readonly end: number;
  readonly name: string;
}

/**
 * Runs the `case-question` job (D-290) in the job's office: the question is embedded, the `TOP_K` nearest chunks of the
 * documents listed in the job are read, the model answers from them alone, and `verifyAnswer` keeps only citations found
 * in what was retrieved. The answer is kept in the AI cache for its asker (24 h), never in a table or in the job row.
 */
@Injectable()
export class CaseAnswerer extends BaseAiService implements OnModuleInit {
  constructor(
    private readonly ai: AiExecutor,
    private readonly registry: AiJobRegistry,
    private readonly cache: AiCache,
    private readonly prisma: PrismaService,
    private readonly cipher: FieldCipher,
    private readonly cls: ClsService<RequestContext>,
  ) {
    super(ai);
  }

  onModuleInit(): void {
    this.registry.register(CASE_QA_JOB, (data, context) => this.run(data, context));
  }

  async run(
    data: Record<string, unknown>,
    { aiJobId, userId, signal }: AiJobContext,
  ): Promise<Record<string, unknown>> {
    const { fileId, language, questionEncrypted, documentIds } = CaseQaFieldsSchema.parse(data);
    const officeId = this.officeId();
    const question = this.cipher.decrypt(questionEncrypted, questionContext(officeId, fileId));
    const file = await this.prisma.db.legalFile.findFirst({
      where: { id: fileId, deletedAt: null },
      select: { id: true },
    });
    if (!file) throw new ResourceNotFoundException();
    const redactionContext = await this.people(fileId, question);
    const passages = await this.retrieve(fileId, documentIds, question, redactionContext, signal);
    // Indexed when asked, replaced since: saying "not found" would be untrue.
    if (passages.length === 0) {
      throw new BusinessRuleException('BIZ-034', 'No document of the file is indexed');
    }
    const result = await this.execute({
      feature: CASE_QA_FEATURE,
      prompt: CASE_QA_V1.build(language === 'AR' ? 'ar' : 'en', {
        question,
        passages: passages.map(({ ref, document, text }) => ({
          ref,
          document: document.name,
          text,
        })),
      }),
      schema: CaseQaOutputSchema,
      redactionContext,
      userId,
      signal,
    });
    const { dropped, ...checked } = verifyAnswer(result.value, passages);
    const stored: StoredAnswer = {
      fileId,
      documentIds: [...new Set(passages.map((passage) => passage.document.id))],
      answer: CaseAnswerSchema.parse({
        ...checked,
        documentsSearched: documentIds.length,
        language,
        provider: result.provider,
        model: result.model,
        promptVersion: result.promptVersion,
        createdAt: new Date().toISOString(),
      }),
    };
    await this.cache.set(officeId, answerKey(aiJobId), stored, CASE_ANSWER_TTL_SECONDS);
    return { citations: checked.citations.length, dropped };
  }

  /** Everyone of the file, plus the office's clients, parties and users the question itself names (D-256). */
  private async people(fileId: string, question: string): Promise<RedactionContext> {
    const [file, named] = await Promise.all([
      fileRedactionContext(this.prisma.db, fileId),
      officeRedactionContext(this.prisma, question),
    ]);
    return {
      names: [...file.names, ...named.names],
      organisations: [...(file.organisations ?? []), ...(named.organisations ?? [])],
    };
  }

  /**
   * The chunks nearest to the question among the listed documents, nearest first: live, in this file, READY, chunks of the
   * current version and model, written after its text was last extracted (their offsets point into it).
   */
  private async retrieve(
    fileId: string,
    documentIds: string[],
    question: string,
    redactionContext: RedactionContext,
    signal: AbortSignal,
  ): Promise<Passage[]> {
    const model = this.ai.embeddingModel;
    if (!model) return [];
    const { vectors } = await this.ai.embed({ texts: [question], redactionContext, signal });
    const [vector] = vectors;
    if (!vector) throw new AppException('AI-001', 'No vector for the question');
    // Ordered by the computed score, not by `<=>`: the HNSW index covers every office and could miss this file's chunks
    // (D-290). The exact distance over one file's chunks misses none.
    const rows = await this.prisma.db.$queryRaw<ChunkRow[]>`
      SELECT c.document_id::text AS "documentId", c.version_number AS "versionNumber",
             c.chunk_index AS "chunkIndex", c.char_start AS "start", c.char_end AS "end", d.name,
             1 - (c.embedding <=> ${`[${vector.join(',')}]`}::vector) AS score
      FROM document_chunks c
      JOIN documents d ON d.id = c.document_id AND d.office_id = c.office_id
        AND d.current_version = c.version_number AND d.deleted_at IS NULL AND d.status = 'READY'
      JOIN document_texts t ON t.document_id = c.document_id AND t.office_id = c.office_id
        AND t.version_number = c.version_number AND t.updated_at <= c.created_at
      WHERE c.office_id = ${this.officeId()}::uuid AND d.file_id = ${fileId}::uuid
        AND c.document_id = ANY(${documentIds}::uuid[]) AND c.model = ${model} AND c.embedding IS NOT NULL
      ORDER BY score DESC, c.id
      LIMIT ${TOP_K}`;
    if (rows.length === 0) return [];
    const texts = await this.prisma.db.documentText.findMany({
      where: {
        OR: rows.map(({ documentId, versionNumber }) => ({ documentId, versionNumber })),
      },
      select: { documentId: true, text: true },
    });
    const textOf = new Map(texts.map((row) => [row.documentId, row.text]));
    return rows.map((row, i) => ({
      ref: `P${i + 1}`,
      document: { id: row.documentId, name: row.name, versionNumber: row.versionNumber },
      chunkIndex: row.chunkIndex,
      start: row.start,
      text: (textOf.get(row.documentId) ?? '').slice(row.start, row.end),
    }));
  }

  private officeId(): OfficeId {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of a case question');
    return officeId;
  }
}
