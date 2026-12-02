/**
 * The HTML subset a document template body may hold (D-272). The output is rebuilt, never passed through: allowed tags
 * are re-emitted with only the allowed attributes (re-serialized from validated values), every other tag is dropped
 * (its text kept, except for script-like elements whose content goes too), comments and declarations go, and text is
 * escaped. Tags are balanced: a stray close is dropped, open ones are closed at the end.
 */
const ALLOWED = new Set([
  'p',
  'br',
  'hr',
  'div',
  'span',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'sub',
  'sup',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]);
const VOID = new Set(['br', 'hr']);
/** Elements whose content is code or foreign markup, never document text. */
const DROP_CONTENT = new Set([
  'script',
  'style',
  'template',
  'iframe',
  'object',
  'embed',
  'noscript',
  'noembed',
  'noframes',
  'textarea',
  'title',
  'svg',
  'math',
  'xmp',
]);

const TAG = /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
const ATTR = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const DIR = /^(rtl|ltr|auto)$/;
const ALIGN = /^\s*text-align\s*:\s*(left|right|center|justify|start|end)\s*;?\s*$/i;
const SPAN = /^[1-9][0-9]?$/;
const CELLS = new Set(['td', 'th']);

/** `&` that does not start an entity, `<` and `>` become entities; entities already there stay as written. */
const escapeText = (text: string) =>
  text
    .replace(/&(?!(?:#[0-9]{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** The attribute's value as re-emitted, or null when it is not one of the allowed forms. */
function safeAttribute(tag: string, name: string, value: string): string | null {
  if (name === 'dir') return DIR.test(value) ? value : null;
  if (name === 'style') {
    const align = ALIGN.exec(value)?.[1];
    return align ? `text-align:${align.toLowerCase()}` : null;
  }
  const span = CELLS.has(tag) && (name === 'colspan' || name === 'rowspan');
  return span && SPAN.test(value) ? value : null;
}

/** The allowed attributes, each once (the first valid one), re-serialized from their validated values. */
function attributes(tag: string, raw: string): string {
  const kept = new Map<string, string>();
  for (const [, name = '', dq, sq, bare] of raw.matchAll(ATTR)) {
    const key = name.toLowerCase();
    const value = kept.has(key) ? null : safeAttribute(tag, key, (dq ?? sq ?? bare ?? '').trim());
    if (value !== null) kept.set(key, value);
  }
  return [...kept].map(([key, value]) => ` ${key}="${value}"`).join('');
}

/** Where the text after an opened script-like element resumes: after its close tag, or at the end. */
function afterContent(input: string, from: number, name: string): number {
  const end = new RegExp(`</${name}\\s*>`, 'i').exec(input.slice(from));
  return end ? from + end.index + end[0].length : input.length;
}

/** Closes the open elements down to and including `name`; nothing when it is not open (a stray close is dropped). */
function closeTo(open: string[], name: string): string {
  const depth = open.lastIndexOf(name);
  let out = '';
  while (depth !== -1 && open.length > depth) out += `</${open.pop()}>`;
  return out;
}

/** An allowed start tag, rebuilt; non-void elements are tracked so they get closed. */
function openTag(open: string[], name: string, rawAttributes = ''): string {
  if (!VOID.has(name)) open.push(name);
  return `<${name}${attributes(name, rawAttributes)}>`;
}

export function sanitizeTemplateHtml(input: string): string {
  let out = '';
  const open: string[] = [];
  let at = 0;
  TAG.lastIndex = 0;
  for (let match = TAG.exec(input); match; match = TAG.exec(input)) {
    out += escapeText(input.slice(at, match.index));
    at = TAG.lastIndex;
    const [, slash, rawName = ''] = match; // no name: a comment, doctype or processing instruction
    const name = rawName.toLowerCase();
    if (!slash && DROP_CONTENT.has(name)) {
      at = afterContent(input, at, name);
      TAG.lastIndex = at;
    } else if (ALLOWED.has(name)) {
      out += slash ? closeTo(open, name) : openTag(open, name, match[3]);
    }
  }
  return out + escapeText(input.slice(at)) + closeTo(open, open[0] ?? '');
}
