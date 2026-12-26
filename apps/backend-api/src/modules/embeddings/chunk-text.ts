/** ≈ 800 tokens of English (≈ 4 characters a token); Arabic takes more tokens, still far under the model's 8,191 (D-271). */
export const CHUNK_CHARS = 3_200;
/** ≈ 100 tokens repeated from the end of the previous chunk, so a sentence cut at a boundary is whole in one of them. */
export const OVERLAP_CHARS = 400;
/**
 * At most this many chunks per document (≈ 1,600,000 characters, ~1,000 pages); the rest is not indexed.
 * shortcut: a fixed cap, until plans carry an indexing budget.
 */
export const MAX_CHUNKS = 500;

/** A chunk as character offsets into the text: `text.slice(start, end)`. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

const SPACE = /\s/;

/** The best place to end a chunk in (from, to]: after a paragraph break, else a line break, else any whitespace. */
function breakBefore(text: string, from: number, to: number): number {
  const window = text.slice(from, to);
  for (const pattern of [/\n\s*\n/g, /\n/g, /\s/g]) {
    let last = -1;
    for (const match of window.matchAll(pattern)) last = match.index + match[0].length;
    if (last > 0) return from + last;
  }
  return to;
}

/**
 * Splits text into overlapping chunks of at most `size` characters (D-271), ending at a paragraph, line or word break
 * in the second half of the window (inside a word only when the window has no whitespace). Each next chunk starts
 * `overlap` characters before the previous end, moved forward to the start of a word. Whitespace-only text gives none.
 */
export function chunkText(text: string, size = CHUNK_CHARS, overlap = OVERLAP_CHARS): Span[] {
  const spans: Span[] = [];
  let start = skipSpace(text, 0);
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) end = breakBefore(text, start + Math.floor(size / 2), end);
    spans.push({ start, end: trimEnd(text, start, end) });
    if (end >= text.length) break;
    start = skipSpace(text, Math.max(wordStart(text, end - overlap, end), start + 1));
  }
  return spans;
}

function skipSpace(text: string, at: number): number {
  let i = at;
  while (i < text.length && SPACE.test(text.charAt(i))) i++;
  return i;
}

function trimEnd(text: string, start: number, end: number): number {
  let i = end;
  while (i > start + 1 && SPACE.test(text.charAt(i - 1))) i--;
  return i;
}

/** The first word start at or after `at` (before `limit`); `at` itself when no whitespace follows. */
function wordStart(text: string, at: number, limit: number): number {
  if (at <= 0 || SPACE.test(text.charAt(at - 1))) return Math.max(at, 0);
  for (let i = at; i < limit; i++) if (SPACE.test(text.charAt(i))) return i + 1;
  return at;
}
