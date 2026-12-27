import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';

import type { RequestContext } from '../../common/context/request-context';
import { UnitOfWork } from '../../database/unit-of-work';
import { AiExecutor } from '../ai/ai-executor';
import type { RedactionContext } from '../ai/redaction';

/** Characters of one document's text the model reads: 30 documents fit one call with their summaries (D-281). */
export const DOCUMENT_CHARS = 8_000;
/** Nearest chunks fetched per claim across the long documents. */
const CHUNKS_PER_CLAIM = 6;

export interface PassageSource {
  readonly id: string;
  readonly versionNumber: number;
  readonly text: string;
}

export interface Hit {
  readonly documentId: string;
  readonly start: number;
  readonly end: number;
  /** 0 for a claim's nearest chunk, 1 for its second… */
  readonly rank: number;
}

const vectorLiteral = (vector: readonly number[]): string => `[${vector.join(',')}]`;

/**
 * What the model reads of each document (D-281): a short document whole; of a long one, the chunks nearest to the claims
 * when embeddings are on (D-271: current version and model only, `hnsw.iterative_scan` because the HNSW scan runs before
 * the filters), in text order, up to `DOCUMENT_CHARS`; otherwise — or when none of its chunks is near a claim — its
 * beginning. The documents are already checked for the caller (the job's list); chunks are read only for them.
 */
@Injectable()
export class EvidencePassages {
  constructor(
    private readonly executor: AiExecutor,
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async select(
    documents: readonly PassageSource[],
    claims: readonly string[],
    redactionContext: RedactionContext,
    signal: AbortSignal,
  ): Promise<Map<string, string[]>> {
    const long = documents.filter((doc) => doc.text.length > DOCUMENT_CHARS);
    const hits = long.length > 0 ? await this.nearest(long, claims, redactionContext, signal) : [];
    return new Map(
      documents.map((doc) => [
        doc.id,
        passagesOf(
          doc,
          hits.filter((h) => h.documentId === doc.id),
        ),
      ]),
    );
  }

  private async nearest(
    documents: readonly PassageSource[],
    claims: readonly string[],
    redactionContext: RedactionContext,
    signal: AbortSignal,
  ): Promise<Hit[]> {
    const model = this.executor.embeddingModel;
    if (!model) return [];
    const { vectors } = await this.executor.embed({ texts: claims, redactionContext, signal });
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of evidence passages');
    const ids = documents.map((doc) => doc.id);
    return this.uow.run(async (tx) => {
      await tx.$executeRaw`SET LOCAL hnsw.iterative_scan = relaxed_order`;
      const hits: Hit[] = [];
      for (const vector of vectors) {
        const rows = await tx.$queryRaw<Omit<Hit, 'rank'>[]>`
            SELECT c.document_id AS "documentId", c.char_start AS "start", c.char_end AS "end"
            FROM document_chunks c
            JOIN documents d ON d.id = c.document_id AND d.office_id = c.office_id
              AND d.current_version = c.version_number AND d.deleted_at IS NULL
            WHERE c.office_id = ${officeId}::uuid AND c.document_id = ANY(${ids}::uuid[])
              AND c.model = ${model} AND c.embedding IS NOT NULL
            ORDER BY c.embedding <=> ${vectorLiteral(vector)}::vector
            LIMIT ${CHUNKS_PER_CLAIM}`;
        hits.push(...rows.map((row, rank) => ({ ...row, rank })));
      }
      return hits;
    });
  }
}

/**
 * A document's passages: whole when short; else its nearest chunks (every claim's best first) up to the budget, shown in
 * text order with overlaps merged; else its beginning.
 */
export function passagesOf(doc: PassageSource, hits: readonly Hit[]): string[] {
  if (doc.text.length <= DOCUMENT_CHARS) return [doc.text];
  let room = DOCUMENT_CHARS;
  const taken = new Set<number>();
  const picked = [...hits]
    .sort((a, b) => a.rank - b.rank)
    .filter((hit) => {
      // The same chunk near two claims is read once.
      if (room <= 0 || taken.has(hit.start)) return false;
      taken.add(hit.start);
      room -= hit.end - hit.start;
      return true;
    });
  const spans = picked
    .sort((a, b) => a.start - b.start)
    .reduce<{ start: number; end: number }[]>((merged, hit) => {
      const last = merged[merged.length - 1];
      if (last && hit.start <= last.end) last.end = Math.max(last.end, hit.end);
      else merged.push({ start: hit.start, end: hit.end });
      return merged;
    }, []);
  const passages: string[] = [];
  let budget = DOCUMENT_CHARS;
  for (const { start, end } of spans) {
    if (budget <= 0) break;
    const passage = doc.text.slice(start, Math.min(end, start + budget));
    passages.push(passage);
    budget -= passage.length;
  }
  return passages.length > 0 ? passages : [doc.text.slice(0, DOCUMENT_CHARS)];
}
