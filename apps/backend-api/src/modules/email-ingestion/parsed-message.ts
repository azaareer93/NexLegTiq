import { createHash } from 'node:crypto';

import { z } from 'zod';

/** The longest body kept, in characters (a long thread of replies fits; the rest is cut, never stored as HTML). */
export const MAX_BODY_CHARS = 100_000;
const MAX_SUBJECT_CHARS = 500;
const MAX_ADDRESSES = 50;
const MAX_MESSAGE_ID_CHARS = 500;

const Email = z.email();

export interface Mailbox {
  readonly address: string;
  readonly name: string | null;
}

/** What the intake keeps of one message Mailgun forwarded (D-300), before any file or sender is considered. */
export interface ParsedMessage {
  readonly messageId: string;
  readonly from: Mailbox | null;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  /** The addresses Mailgun delivered it to (the route's matched recipients). */
  readonly recipients: readonly string[];
  readonly subject: string;
  readonly sentAt: Date | null;
  readonly bodyText: string;
  readonly spamFlagged: boolean;
  /** DKIM or SPF passed at Mailgun for a domain aligned with the From address (D-300). */
  readonly senderVerified: boolean;
}

type Header = readonly [string, string];

/** `message-headers`: Mailgun's JSON array of `[name, value]` pairs, in the message's order. Anything else: none. */
export function parseHeaders(raw: string | undefined): Header[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string',
    );
  } catch {
    return [];
  }
}

const valuesOf = (headers: readonly Header[], name: string): string[] =>
  headers.filter(([key]) => key.toLowerCase() === name.toLowerCase()).map(([, value]) => value);

/** Removes control characters (tab and new line kept) and normalises line ends; bidi controls stay (Arabic text). */
export function cleanText(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/\n{4,}/g, '\n\n\n')
  );
}

const oneLine = (text: string, max: number) =>
  cleanText(text).replace(/\s+/g, ' ').trim().slice(0, max);

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** A plain-text reading of an HTML body, for messages without a text part: never stored or shown as HTML. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, code: string) => {
      if (code.startsWith('#x') || code.startsWith('#X')) {
        return safeCodePoint(Number.parseInt(code.slice(2), 16)) ?? entity;
      }
      if (code.startsWith('#')) return safeCodePoint(Number.parseInt(code.slice(1), 10)) ?? entity;
      return ENTITIES[code.toLowerCase()] ?? entity;
    })
    .replace(/[ \t]+\n/g, '\n');
}

function safeCodePoint(code: number): string | null {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null;
}

interface ListState {
  quoted: boolean;
  angle: number;
}

/** Tracks quotes and angle brackets; true when `char` is a separating comma. */
function separates(char: string, state: ListState): boolean {
  if (char === '"' && state.angle === 0) state.quoted = !state.quoted;
  else if (!state.quoted && char === '<') state.angle += 1;
  else if (!state.quoted && char === '>') state.angle = Math.max(0, state.angle - 1);
  return char === ',' && !state.quoted && state.angle === 0;
}

/** Splits an address list at commas outside quotes and angle brackets. */
function splitList(list: string): string[] {
  const parts: string[] = [''];
  const state: ListState = { quoted: false, angle: 0 };
  for (const char of list) {
    if (separates(char, state)) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** One mailbox (`Name <a@b.c>`, `a@b.c`); null when the address is not a valid email address. */
export function parseMailbox(text: string): Mailbox | null {
  const angle = /<([^<>]*)>\s*$/.exec(text);
  const address = (angle ? (angle[1] ?? '') : text).trim().toLowerCase();
  if (address.length > 254 || !Email.safeParse(address).success) return null;
  const rawName = angle ? text.slice(0, angle.index) : '';
  const name = oneLine(rawName.replace(/^\s*"|"\s*$/g, ''), 200);
  return { address, name: name || null };
}

export function parseAddressList(list: string | undefined): string[] {
  const addresses = splitList(list ?? '')
    .map(parseMailbox)
    .filter((mailbox): mailbox is Mailbox => mailbox !== null)
    .map((mailbox) => mailbox.address);
  return [...new Set(addresses)].slice(0, MAX_ADDRESSES);
}

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/** Relaxed DMARC-style alignment: the same domain, or one a sub-domain of the other. */
export function aligned(domain: string, fromDomain: string): boolean {
  const a = domain.toLowerCase().replace(/\.$/, '');
  const b = fromDomain.toLowerCase().replace(/\.$/, '');
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** Every `d=` of the message's DKIM-Signature headers. */
function dkimDomains(headers: readonly Header[]): string[] {
  return valuesOf(headers, 'DKIM-Signature').map(
    (value) => /(?:^|;)\s*d\s*=\s*([^;\s]+)/i.exec(value)?.[1] ?? '',
  );
}

const allPass = (values: readonly string[]) =>
  values.length > 0 && values.every((value) => value.trim().toLowerCase() === 'pass');

/**
 * Whether the From domain is vouched for (D-300). Mailgun reports only pass/fail (X-Mailgun-Dkim-Check-Result,
 * X-Mailgun-Spf), not for which domain, so the domain is checked here: DKIM counts when every signature's `d=` is aligned
 * with the From domain, SPF when the envelope sender's domain is. A sender who adds the same headers to the message
 * itself gains nothing: every copy must say Pass, and Mailgun adds its own.
 */
export function senderVerified(
  headers: readonly Header[],
  fromAddress: string,
  envelopeSender: string | undefined,
): boolean {
  const fromDomain = domainOf(fromAddress);
  const dkim = dkimDomains(headers);
  const dkimOk =
    allPass(valuesOf(headers, 'X-Mailgun-Dkim-Check-Result')) &&
    dkim.length > 0 &&
    dkim.every((domain) => domain !== '' && aligned(domain, fromDomain));
  const sender = envelopeSender ? parseMailbox(envelopeSender) : null;
  const spfOk =
    allPass(valuesOf(headers, 'X-Mailgun-Spf')) &&
    sender !== null &&
    aligned(domainOf(sender.address), fromDomain);
  return dkimOk || spfOk;
}

/** Without a Message-Id, a hash of what identifies the message: a re-sent post is still recognised. */
function messageIdOf(headers: readonly Header[], fallback: string): string {
  const raw = valuesOf(headers, 'Message-Id')[0] ?? '';
  const id = oneLine(raw, MAX_MESSAGE_ID_CHARS + 2).replace(/^<|>$/g, '');
  if (id) return id.slice(0, MAX_MESSAGE_ID_CHARS);
  return `sha256:${createHash('sha256').update(fallback).digest('hex')}`;
}

function dateOf(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Reads Mailgun's parsed-message fields (Routes `forward()`): `from`, `sender`, `recipient`, `subject`, `body-plain`,
 * `body-html`, `message-headers`. The text part wins over the HTML one; HTML is reduced to text.
 */
export function parseMailgunMessage(fields: Readonly<Record<string, string>>): ParsedMessage {
  const headers = parseHeaders(fields['message-headers']);
  const field = (name: string, header: string) =>
    fields[name] ?? valuesOf(headers, header)[0] ?? '';
  const from = parseMailbox(field('from', 'From')) ?? parseMailbox(fields.sender ?? '');
  const subject = oneLine(field('subject', 'Subject'), MAX_SUBJECT_CHARS);
  const bodyText = bodyOf(fields);
  const dateHeader = valuesOf(headers, 'Date')[0] ?? fields.Date ?? '';
  const list = (header: string) => valuesOf(headers, header).join(',') || fields[header];
  return {
    messageId: messageIdOf(headers, [from?.address, dateHeader, subject, bodyText].join('\n')),
    from,
    to: parseAddressList(list('To')),
    cc: parseAddressList(list('Cc')),
    recipients: parseAddressList(fields.recipient),
    subject,
    sentAt: dateOf(dateHeader),
    bodyText,
    spamFlagged: valuesOf(headers, 'X-Mailgun-Sflag').some(
      (value) => value.trim().toLowerCase() === 'yes',
    ),
    senderVerified: from ? senderVerified(headers, from.address, fields.sender) : false,
  };
}

/** The text part, else the HTML part read as text; cleaned and cut to `MAX_BODY_CHARS`. */
function bodyOf(fields: Readonly<Record<string, string>>): string {
  const plain = fields['body-plain'];
  const body = plain?.trim() ? plain : htmlToText(fields['body-html'] ?? '');
  return cleanText(body).trim().slice(0, MAX_BODY_CHARS);
}
