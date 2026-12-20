import { normalizeArabic } from '@nexlegtiq/shared-utils';

import type { EvidenceOutput } from '../ai/prompts/evidence-suggestions.v1';

/** A claim as the model knows it (`C1`) and its row. */
export interface ClaimRef {
  readonly ref: string;
  readonly id: string;
}

/** A document as the model knows it (`D1`), the version read and that version's whole text. */
export interface DocumentRef {
  readonly ref: string;
  readonly id: string;
  readonly versionNumber: number;
  readonly text: string;
}

export type NewSuggestion =
  | {
      readonly kind: 'SUPPORT';
      readonly claimId: string;
      readonly documentId: string;
      readonly versionNumber: number;
      readonly excerpt: string;
      readonly strength: 'STRONG' | 'PARTIAL' | 'WEAK';
      readonly rationale: string;
    }
  | { readonly kind: 'MISSING'; readonly claimId: string; readonly rationale: string };

/** Shorter excerpts ("the rent") would be found anywhere and prove nothing. */
export const MIN_EXCERPT_CHARS = 12;

const squash = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Letter variants, diacritics, case and quote marks do not make a quote false (as for contract clauses, D-282). */
const fold = (text: string): string =>
  squash(normalizeArabic(text.normalize('NFKC')).replace(/["'«»“”‘’]/gu, ''));

const quotes = (text: string, excerpt: string): boolean =>
  excerpt.length >= MIN_EXCERPT_CHARS && text.includes(excerpt);

/**
 * Keeps what the model said that can be trusted (D-281): known claims and documents only, one support per claim and
 * document, and only excerpts found in the document's text (whitespace, case, quote marks and Arabic letter variants aside) — anything else is
 * dropped and counted. Missing-evidence items are kept once per claim.
 */
export function toSuggestions(
  output: EvidenceOutput,
  claims: readonly ClaimRef[],
  documents: readonly DocumentRef[],
): { readonly suggestions: NewSuggestion[]; readonly dropped: number } {
  const claimByRef = new Map(claims.map((claim) => [claim.ref, claim.id]));
  const documentByRef = new Map(
    documents.map((doc) => [doc.ref, { ...doc, text: fold(doc.text) }]),
  );
  const suggestions: NewSuggestion[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const entry of output.claims) {
    const claimId = claimByRef.get(entry.claim);
    if (!claimId) {
      dropped += entry.evidence.length;
      continue;
    }
    for (const item of entry.evidence) {
      const doc = documentByRef.get(item.document);
      const excerpt = squash(item.excerpt);
      const key = `${claimId}:${item.document}`;
      if (!doc || seen.has(key) || !quotes(doc.text, fold(excerpt))) {
        dropped += 1;
        continue;
      }
      seen.add(key);
      suggestions.push({
        kind: 'SUPPORT',
        claimId,
        documentId: doc.id,
        versionNumber: doc.versionNumber,
        excerpt,
        strength: item.strength,
        rationale: item.rationale,
      });
    }
    for (const rationale of new Set(entry.missing)) {
      suggestions.push({ kind: 'MISSING', claimId, rationale });
    }
  }
  return { suggestions, dropped };
}
