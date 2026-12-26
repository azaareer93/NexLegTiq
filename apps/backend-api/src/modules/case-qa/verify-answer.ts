import type { CaseAnswer, CaseAnswerCitation } from '@nexlegtiq/shared-contracts';
import { normalizeArabic } from '@nexlegtiq/shared-utils';

import type { CaseQaOutput } from '../ai/prompts/case-qa.v1';

/** A retrieved chunk as the model knows it (`P1`), where it is in its version's text, and that text. */
export interface Passage {
  readonly ref: string;
  readonly document: CaseAnswerCitation['document'];
  readonly chunkIndex: number;
  readonly start: number;
  readonly text: string;
}

/** Shorter quotes ("the rent") are found anywhere and prove nothing (as evidence excerpts, D-281). */
export const MIN_QUOTE_CHARS = 12;

/**
 * Text folded for comparison — letter variants, diacritics, case, quote marks and spacing do not make a quote false
 * (D-281) — with the offset in the source of every folded character, so a match is cut from the source itself. Folded one
 * letter and its marks at a time: compatibility forms compose only inside one.
 */
function foldWithOffsets(text: string): { folded: string; starts: number[]; ends: number[] } {
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gsu)) {
    const letter = normalizeArabic(match[0].normalize('NFKC'))
      .replace(/["'«»“”‘’\p{Cf}]/gu, '')
      .replace(/[\s\p{Cc}]+/gu, ' ');
    const piece = letter === ' ' && (folded === '' || folded.endsWith(' ')) ? '' : letter;
    for (let i = 0; i < piece.length; i++) {
      starts.push(match.index);
      ends.push(match.index + match[0].length);
    }
    folded += piece;
  }
  return { folded, starts, ends };
}

/** Where `quote` is in `source`, as offsets of the source; null when it is not there or too short to prove anything. */
export function findQuote(source: string, quote: string): { start: number; end: number } | null {
  const needle = foldWithOffsets(quote).folded.trim();
  if (needle.length < MIN_QUOTE_CHARS) return null;
  const { folded, starts, ends } = foldWithOffsets(source);
  const at = folded.indexOf(needle);
  const start = starts[at];
  const end = ends[at + needle.length - 1];
  return at < 0 || start === undefined || end === undefined ? null : { start, end };
}

const MARKER = /\[\s*(P\d+(?:\s*[,،;؛]\s*P\d+)*)\s*\]/gi;

/**
 * Keeps of the model's answer only what the retrieved passages support (D-290): a citation must name a passage that was
 * retrieved and quote words that are in it; anything else is removed, with its markers, and counted. `[P1]` markers become
 * the numbers of the citations left (`[1]`). No citation left means no answer: an unsupported one would be a guess.
 */
export function verifyAnswer(
  output: CaseQaOutput,
  passages: readonly Passage[],
): Pick<CaseAnswer, 'status' | 'answer' | 'citations'> & { readonly dropped: number } {
  const byRef = new Map(passages.map((passage) => [passage.ref, passage]));
  const citations: CaseAnswerCitation[] = [];
  const numbers = new Map<string, number[]>();
  let dropped = 0;
  for (const { passage: named, quote } of output.found ? output.citations : []) {
    const ref = named.toUpperCase();
    const passage = byRef.get(ref);
    const found = passage && findQuote(passage.text, quote);
    if (!found) {
      dropped += 1;
      continue;
    }
    const number = citations.length + 1;
    citations.push({
      number,
      document: passage.document,
      chunkIndex: passage.chunkIndex,
      quote: passage.text.slice(found.start, found.end),
      start: passage.start + found.start,
      end: passage.start + found.end,
    });
    numbers.set(ref, [...(numbers.get(ref) ?? []), number]);
  }
  const answer = output.answer
    // A "[1]" the model wrote itself would pass for one of our markers.
    .replace(/\[(\d+)\]/g, '($1)')
    .replace(MARKER, (_marker, refs: string) =>
      refs
        .split(/[,،;؛]/)
        .map((ref) => {
          const known = numbers.get(ref.trim().toUpperCase());
          if (!known) dropped += 1;
          return (known ?? []).map((number) => `[${number}]`).join('');
        })
        .join(''),
    )
    .replace(/[ \t]+(?=[.,،؛;:!?؟]|$)/gm, '')
    .trim();
  if (citations.length === 0 || !answer) {
    return { status: 'NOT_FOUND', answer: null, citations: [], dropped };
  }
  return { status: dropped > 0 ? 'PARTIALLY_VERIFIED' : 'VERIFIED', answer, citations, dropped };
}
