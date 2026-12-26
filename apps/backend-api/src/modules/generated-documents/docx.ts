import { ZipFile } from 'yazl';

import { BLOCKS, decodeEntities, htmlTokens } from './filled-html';
import type { HtmlToken } from './filled-html';

/**
 * A Word document from filled template HTML (D-283), written by hand: no DOCX library (bundle size, licence). Paragraphs
 * carry the direction of their block (`dir`) or of the template, Arabic runs are marked right-to-left, and the default
 * font is Amiri (not embedded: Word falls back to its own Arabic font where Amiri is not installed).
 * shortcut: lists are paragraphs with a typed "• " / "1. ", rowspan is ignored and blockquote is a plain paragraph;
 * move to real numbering and vMerge if offices need them.
 */
export async function renderDocx(html: string, language: 'AR' | 'EN'): Promise<Buffer> {
  return zip([
    ['[Content_Types].xml', CONTENT_TYPES],
    ['word/document.xml', documentXml(wordBody(html, language), language)],
    ['_rels/.rels', ROOT_RELS],
    ['word/_rels/document.xml.rels', DOCUMENT_RELS],
    ['word/styles.xml', STYLES],
  ]);
}

/** The body of `word/document.xml` (exported for tests). */
export const wordBody = (html: string, language: 'AR' | 'EN'): string =>
  new DocxWriter(language === 'AR').write(html);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const CONTENT_TYPES = `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
const ROOT_RELS = `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
const DOCUMENT_RELS = `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
const STYLES = `${XML}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Amiri" w:hAnsi="Amiri" w:eastAsia="Amiri" w:cs="Amiri"/><w:sz w:val="26"/><w:szCs w:val="26"/><w:lang w:val="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`;
const BORDER = '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>';
const TABLE_BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
  .join('');
/** A4 text width in twentieths of a point (21 cm less 2 × 2 cm margins). */
const TEXT_WIDTH = 9638;
/** Heading sizes in half-points. */
const HEADINGS: Readonly<Record<string, number>> = { h1: 36, h2: 32, h3: 28, h4: 26 };
const INLINE: Readonly<Record<string, string>> = {
  b: 'b',
  strong: 'b',
  i: 'i',
  em: 'i',
  u: 'u',
  s: 's',
  sub: 'sub',
  sup: 'sup',
};
const FORMATTING = new Set([...Object.keys(INLINE), 'span', 'bdi']);
/** Run properties by the inline formatting that turns them on. */
const RUN_PROPERTIES: Readonly<Record<string, string>> = {
  b: '<w:b/><w:bCs/>',
  i: '<w:i/><w:iCs/>',
  s: '<w:strike/>',
  u: '<w:u w:val="single"/>',
  sub: '<w:vertAlign w:val="subscript"/>',
  sup: '<w:vertAlign w:val="superscript"/>',
};
/** Arabic-script letters, with the spaces and punctuation between them: one right-to-left run. */
const ARABIC =
  /([\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]+(?:[\s\u060c\u061b\u061f.,:;()-]+[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufeff]+)*)/;

/** XML 1.0 refuses C0 controls other than tab, line feed and carriage return, and U+FFFE/FFFF. */
const allowedInXml = (char: string) => {
  const code = char.charCodeAt(0);
  return (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) && code < 0xfffe;
};

const xml = (text: string) =>
  Array.from(text)
    .filter(allowedInXml)
    .join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const attribute = (attributes: string, name: string) =>
  new RegExp(`${name}="([^"]*)"`).exec(attributes)?.[1];

interface Block {
  readonly tag: string;
  readonly dir?: string | undefined;
  readonly align?: string | undefined;
  /** A list item's "• " or "1. ", typed before its first paragraph. */
  prefix?: string | undefined;
  written: boolean;
  items: number;
}

interface Flow {
  readonly kind: 'flow';
  readonly parts: string[];
}
interface Table {
  readonly kind: 'table';
  readonly rows: string[][];
  /** Grid columns each row spans so far. */
  readonly spans: number[];
  readonly rtl: boolean;
}
interface Cell extends Flow {
  readonly span: number;
  /** How many blocks are open inside it: its own `td` closes it only at this depth. */
  readonly depth: number;
}

const isCell = (frame: Flow | Table | undefined): frame is Cell =>
  frame?.kind === 'flow' && 'span' in frame;

/** The last item that passes (`Array.prototype.findLast` is ES2023; the workspace compiles to ES2022). */
function lastOf<T>(items: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && test(item)) return item;
  }
  return undefined;
}

class DocxWriter {
  private readonly frames: (Flow | Table)[] = [{ kind: 'flow', parts: [] }];
  private readonly blocks: Block[] = [];
  private readonly inline: string[] = [];
  private runs: string[] | null = null;

  constructor(private readonly rtl: boolean) {}

  write(html: string): string {
    for (const token of htmlTokens(html)) this.token(token);
    this.flush();
    return (this.frames[0] as Flow).parts.join('');
  }

  /** Tags with their own handling; other blocks and inline formatting are handled by kind. */
  private readonly tags: Readonly<
    Record<string, (closing: boolean, attributes: string, tag: string) => void>
  > = {
    br: () => this.paragraph().push('<w:r><w:br/></w:r>'),
    hr: () => this.rule(),
    table: (closing) => this.tableTag(closing),
    tr: (closing) => (closing ? undefined : this.row()),
    td: (closing, attributes, tag) => this.cellTag(tag, closing, attributes),
    th: (closing, attributes, tag) => this.cellTag(tag, closing, attributes),
  };

  private token({ tag = '', closing = false, attributes = '', text }: HtmlToken): void {
    if (text !== undefined) this.text(decodeEntities(text.replace(/[ \t\r\n\f]+/g, ' ')));
    else if (Object.hasOwn(this.tags, tag)) this.tags[tag]?.(closing, attributes, tag);
    else if (FORMATTING.has(tag)) this.formatting(tag, closing);
    else if (BLOCKS.has(tag)) this.blockTag(tag, closing, attributes);
  }

  private rule(): void {
    this.flush();
    this.emit(`<w:p><w:pPr>${BORDER}</w:pPr></w:p>`);
  }

  private formatting(tag: string, closing: boolean): void {
    if (!closing) this.inline.push(tag);
    else if (this.inline.includes(tag)) this.inline.splice(this.inline.lastIndexOf(tag), 1);
  }

  private blockTag(tag: string, closing: boolean, attributes: string): void {
    this.flush();
    if (closing) {
      const block = this.blocks.pop();
      // An empty paragraph or heading keeps its line, as in the browser.
      if (block && !block.written && /^(p|h[1-4]|li)$/.test(block.tag)) {
        this.emit(`<w:p>${this.paragraphProperties(block)}</w:p>`);
      }
      return;
    }
    const parent = this.blocks.at(-1);
    let prefix: string | undefined;
    if (tag === 'li' && parent) {
      parent.items += 1;
      prefix = parent.tag === 'ol' ? `${parent.items}. ` : '• ';
    }
    this.blocks.push({
      tag,
      dir: attribute(attributes, 'dir'),
      align: /text-align:(\w+)/.exec(attributes)?.[1],
      prefix,
      written: false,
      items: 0,
    });
  }

  private tableTag(closing: boolean): void {
    this.flush();
    const top = this.frames.at(-1);
    if (!closing) {
      this.frames.push({ kind: 'table', rows: [], spans: [], rtl: this.direction() === 'rtl' });
    } else if (top?.kind === 'table') {
      this.frames.pop();
      this.emit(tableXml(top));
    }
  }

  private row(): void {
    const top = this.frames.at(-1);
    if (top?.kind !== 'table') return;
    this.flush();
    top.rows.push([]);
    top.spans.push(0);
  }

  /** A cell of an open table; outside one, `td`/`th` is a plain block. */
  private cellTag(tag: string, closing: boolean, attributes: string): void {
    const top = this.frames.at(-1);
    if (!closing && top?.kind === 'table') this.openCell(top, tag, attributes);
    else if (closing && isCell(top) && top.depth === this.blocks.length) this.closeCell(top, tag);
    else this.blockTag(tag, closing, attributes);
  }

  private openCell(table: Table, tag: string, attributes: string): void {
    this.flush();
    if (table.rows.length === 0) this.row();
    this.blockTag(tag, false, attributes);
    const span = Number(attribute(attributes, 'colspan') ?? 1);
    const cell: Cell = { kind: 'flow', parts: [], span, depth: this.blocks.length };
    this.frames.push(cell);
  }

  private closeCell(cell: Cell, tag: string): void {
    this.flush();
    this.frames.pop();
    this.blockTag(tag, true, '');
    const table = this.frames.at(-1) as Table;
    const content = cell.parts.join('');
    // A cell ends with a paragraph (OOXML), also after a nested table.
    const body = content.endsWith('</w:p>') ? content : `${content}<w:p/>`;
    const gridSpan = cell.span > 1 ? `<w:gridSpan w:val="${cell.span}"/>` : '';
    table.rows
      .at(-1)
      ?.push(`<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${gridSpan}</w:tcPr>${body}</w:tc>`);
    table.spans[table.spans.length - 1] = (table.spans.at(-1) ?? 0) + cell.span;
  }

  private text(text: string): void {
    if (!this.runs && text.trim() === '') return; // whitespace between blocks
    const runs = this.paragraph();
    const properties = this.runProperties();
    text.split(ARABIC).forEach((part, index) => {
      if (!part) return;
      // Odd parts are the Arabic captures; `rtl` comes last in the schema's order.
      const rPr = properties + (index % 2 === 1 ? '<w:rtl/>' : '');
      const wrapped = rPr ? `<w:rPr>${rPr}</w:rPr>` : '';
      runs.push(`<w:r>${wrapped}<w:t xml:space="preserve">${xml(part)}</w:t></w:r>`);
    });
  }

  /** The open paragraph's runs, opening one (with a list item's prefix) when none is. */
  private paragraph(): string[] {
    if (this.runs) return this.runs;
    this.runs = [];
    const block = this.blocks.at(-1);
    if (block) block.written = true;
    if (block?.prefix) {
      const prefix = block.prefix;
      block.prefix = undefined;
      this.text(prefix);
    }
    return this.runs;
  }

  private flush(): void {
    if (!this.runs) return;
    this.emit(`<w:p>${this.paragraphProperties()}${this.runs.join('')}</w:p>`);
    this.runs = null;
  }

  /** Into the nearest flow: content directly in a table (outside a cell) goes before the table. */
  private emit(part: string): void {
    const flow = lastOf(this.frames, (frame) => frame.kind === 'flow') as Flow | undefined;
    flow?.parts.push(part);
  }

  private direction(blocks: readonly Block[] = this.blocks): string {
    const dir = lastOf(blocks, (block) => Boolean(block.dir) && block.dir !== 'auto')?.dir;
    return dir ?? (this.rtl ? 'rtl' : 'ltr');
  }

  /** Of the open blocks, plus the one just closed (an empty paragraph). */
  private paragraphProperties(closed?: Block): string {
    const blocks = closed ? [...this.blocks, closed] : this.blocks;
    const rtl = this.direction(blocks) === 'rtl';
    const align = lastOf(blocks, (block) => Boolean(block.align))?.align;
    return `<w:pPr>${rtl ? '<w:bidi/>' : ''}${justification(align, rtl)}</w:pPr>`;
  }

  /** Bold, italic…, in schema order; headings and header cells are bold, headings sized. */
  private runProperties(): string {
    const on = new Set(this.inline.map((tag) => INLINE[tag]));
    const size = this.blocks.map((block) => HEADINGS[block.tag]).find(Boolean);
    if (size || this.blocks.some((block) => block.tag === 'th')) on.add('b');
    const pick = (flag: string) => (on.has(flag) ? (RUN_PROPERTIES[flag] ?? '') : '');
    const sized = size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : '';
    // Size sits between strike and underline in the schema.
    return `${pick('b')}${pick('i')}${pick('s')}${sized}${pick('u')}${pick('sub') || pick('sup')}`;
  }
}

/**
 * `jc` of a paragraph. Word reads `left`/`right` of a right-to-left paragraph as its start/end, so start is the default
 * (nothing written) and end is `right` in both directions; a physical left/right is turned into start/end first.
 */
function justification(align: string | undefined, rtl: boolean): string {
  const logical =
    align === 'left'
      ? rtl
        ? 'end'
        : 'start'
      : align === 'right'
        ? rtl
          ? 'start'
          : 'end'
        : align;
  if (logical === 'center') return '<w:jc w:val="center"/>';
  if (logical === 'justify') return '<w:jc w:val="both"/>';
  if (logical === 'end') return '<w:jc w:val="right"/>';
  return '';
}

function tableXml(table: { rows: string[][]; rtl: boolean; spans: number[] }): string {
  const rows = table.rows.filter((row) => row.length > 0);
  if (rows.length === 0) return '';
  const columns = Math.max(1, ...table.spans);
  const width = Math.floor(TEXT_WIDTH / columns);
  const grid = `<w:gridCol w:w="${width}"/>`.repeat(columns);
  return `<w:tbl><w:tblPr>${table.rtl ? '<w:bidiVisual/>' : ''}<w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${TABLE_BORDERS}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows.map((row) => `<w:tr>${row.join('')}</w:tr>`).join('')}</w:tbl>`;
}

function documentXml(body: string, language: 'AR' | 'EN'): string {
  // The body ends with a paragraph: Word reports a document that ends with a table as damaged.
  const content = body.endsWith('</w:tbl>') || body === '' ? `${body}<w:p/>` : body;
  const bidi = language === 'AR' ? '<w:bidi/>' : '';
  return `${XML}<w:document ${W}><w:body>${content}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/>${bidi}</w:sectPr></w:body></w:document>`;
}

/** `[Content_Types].xml` first and `word/document.xml` second: the upload type check looks for both names near the start. */
function zip(entries: readonly (readonly [string, string])[]): Promise<Buffer> {
  const file = new ZipFile();
  const mtime = new Date('2026-01-01T00:00:00Z');
  for (const [name, content] of entries)
    file.addBuffer(Buffer.from(content, 'utf8'), name, { mtime });
  file.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    file.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    file.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    file.outputStream.on('error', reject);
  });
}
