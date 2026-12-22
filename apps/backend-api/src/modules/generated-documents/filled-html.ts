import { esc } from '../invoices/pdf/invoice-pdf.html';

const TOKEN = /\{\{([^{}]*)\}\}/g;

/** What a field without a value prints as: a line to write on (D-283). */
export const MISSING_MARK = '<span class="nlq-missing">__________</span>';

export interface FilledTemplate {
  readonly html: string;
  /** Every merge field the body uses, once, in order. */
  readonly fields: string[];
  readonly missing: string[];
  readonly overridden: string[];
}

/**
 * Fills a sanitized template body (D-272) with the file's values and the user's overrides (D-283). Every value is
 * escaped and isolated in `<bdi>`, so an English name keeps its order inside Arabic text and the reverse; its line
 * breaks become `<br>`. A field without a value prints `MISSING_MARK` and is listed in `missing`.
 */
export function fillTemplate(
  body: string,
  values: ReadonlyMap<string, string>,
  overrides: Readonly<Record<string, string>> = {},
): FilledTemplate {
  const fields = new Set<string>();
  const missing = new Set<string>();
  const overridden = new Set<string>();
  const html = body.replace(TOKEN, (_token, inner: string) => {
    const path = inner.trim();
    fields.add(path);
    const typed = Object.hasOwn(overrides, path) ? overrides[path] : undefined;
    if (typed) overridden.add(path);
    const value = typed || values.get(path);
    if (!value) {
      missing.add(path);
      return MISSING_MARK;
    }
    return `<bdi>${esc(value).replace(/\r?\n/g, '<br>')}</bdi>`;
  });
  return { html, fields: [...fields], missing: [...missing], overridden: [...overridden] };
}

export interface HtmlToken {
  readonly tag?: string;
  readonly closing?: boolean;
  readonly attributes?: string;
  readonly text?: string;
}

const PART = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>|([^<]+)/g;

/** The tags and text runs of filled HTML: the sanitized subset (balanced, attributes re-serialized) plus `bdi`/`span`. */
export function* htmlTokens(html: string): Generator<HtmlToken> {
  for (const [, slash, tag, attributes = '', text] of html.matchAll(PART)) {
    if (text !== undefined) yield { text };
    else yield { tag: tag?.toLowerCase(), closing: slash === '/', attributes };
  }
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

/** Text with its entities decoded. shortcut: other named entities (`&copy;`) stay as written; add them to NAMED if used. */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]*);/g,
    (entity, name: string) => {
      if (!name.startsWith('#')) return NAMED[name.toLowerCase()] ?? entity;
      const hex = name[1] === 'x' || name[1] === 'X';
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    },
  );
}

/** Elements that start a line of their own. */
export const BLOCKS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'table',
  'tr',
  'hr',
]);

/** The document's text for search (D-283): one line per block, cells apart, whitespace collapsed. */
export function plainText(html: string): string {
  let text = '';
  for (const token of htmlTokens(html)) {
    if (token.text !== undefined) text += decodeEntities(token.text.replace(/[ \t\r\n\f]+/g, ' '));
    else if (token.tag === 'br' || (token.tag && BLOCKS.has(token.tag))) text += '\n';
    else if (token.tag === 'td' || token.tag === 'th') text += ' ';
  }
  return text
    .split('\n')
    .map((line) => line.replace(/ {2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}
