import { normalizeArabic } from '@nexlegtiq/shared-utils';

/** Folded for matching: Arabic forms and case folded, quotes and spacing ignored (a model re-flows whitespace). */
const fold = (text: string): string =>
  normalizeArabic(text.normalize('NFKC'))
    .replace(/["'“”‘’«»]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The clauses whose excerpt really is in the contract (D-274): an excerpt is kept when every piece of it (an ellipsis
 * splits pieces) appears in the source, in order. The rest are hallucinated quotes: dropped and counted.
 */
export function keepQuoted<T extends { readonly excerpt: string }>(
  clauses: readonly T[],
  source: string,
): { kept: T[]; dropped: number } {
  const haystack = fold(source);
  const quoted = (excerpt: string): boolean => {
    const pieces = excerpt
      .split(/\.{3}|…/)
      .map(fold)
      .filter((piece) => piece.length > 0);
    let from = 0;
    for (const piece of pieces) {
      const at = haystack.indexOf(piece, from);
      if (at < 0) return false;
      from = at + piece.length;
    }
    return pieces.length > 0;
  };
  const kept = clauses.filter((clause) => quoted(clause.excerpt));
  return { kept, dropped: clauses.length - kept.length };
}
