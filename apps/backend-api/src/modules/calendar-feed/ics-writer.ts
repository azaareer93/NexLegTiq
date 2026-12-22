/**
 * A tiny RFC 5545 writer for the calendar feed (MVP-200, D-286): only what a read-only subscription needs — timed and
 * all-day VEVENTs in UTC, TEXT escaping and 75-octet line folding. Hand-written rather than a dependency: the format
 * subset is small and the output is checked against a real parser (ical.js) in the specs.
 */

export interface IcsEvent {
  /** Stable per source row (`session-<id>@nexlegtiq`), so a changed hearing replaces its event instead of adding one. */
  readonly uid: string;
  readonly start: Date;
  /** Timed events end here; all-day events last one day. */
  readonly end?: Date;
  readonly allDay?: boolean;
  readonly summary: string;
  readonly description?: string;
  readonly location?: string;
  /** When the source row last changed: DTSTAMP and LAST-MODIFIED. */
  readonly modifiedAt: Date;
}

export interface IcsCalendar {
  readonly name: string;
  /** The office's IANA zone: calendar apps show the events in it (times are written in UTC). */
  readonly timezone: string;
  readonly events: readonly IcsEvent[];
}

const CRLF = '\r\n';
const MAX_OCTETS = 75;
const HOUR_MS = 3_600_000;

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

/** `20261221T093000Z` */
export function utcStamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

/** `20261221`, from the UTC calendar day (task due dates are stored as `date`, read back at UTC midnight). */
export function dateStamp(date: Date): string {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

/** TEXT values: backslash, semicolon and comma escaped, line breaks as `\n`; other control characters dropped. */
export function escapeText(value: string): string {
  return (
    value
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n')
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
  );
}

/** Folds a content line at 75 octets without splitting a UTF-8 character (Arabic text is 2 bytes per letter). */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char, 'utf8');
    // Continuation lines start with a space, which counts towards their 75 octets.
    const limit = parts.length === 0 ? MAX_OCTETS : MAX_OCTETS - 1;
    if (octets + size > limit) {
      parts.push(current);
      current = '';
      octets = 0;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

function eventLines(event: IcsEvent): string[] {
  const lines = [
    'BEGIN:VEVENT',
    `UID:${escapeText(event.uid)}`,
    `DTSTAMP:${utcStamp(event.modifiedAt)}`,
    `LAST-MODIFIED:${utcStamp(event.modifiedAt)}`,
  ];
  if (event.allDay) {
    const next = new Date(event.start.getTime() + 24 * HOUR_MS);
    lines.push(
      `DTSTART;VALUE=DATE:${dateStamp(event.start)}`,
      `DTEND;VALUE=DATE:${dateStamp(next)}`,
    );
  } else {
    const end =
      event.end && event.end > event.start ? event.end : new Date(event.start.getTime() + HOUR_MS);
    lines.push(`DTSTART:${utcStamp(event.start)}`, `DTEND:${utcStamp(end)}`);
  }
  lines.push(`SUMMARY:${escapeText(event.summary)}`);
  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
  lines.push('TRANSP:OPAQUE', 'END:VEVENT');
  return lines;
}

/** The whole feed, CRLF line endings, folded. */
export function writeCalendar(calendar: IcsCalendar): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//NexLegTiq//Calendar feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(calendar.name)}`,
    `X-WR-TIMEZONE:${escapeText(calendar.timezone)}`,
    // How often a client should poll (honoured by Apple and Outlook; Google decides for itself).
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    // The times below are UTC; the zone is declared so strict clients have a VTIMEZONE to resolve.
    'BEGIN:VTIMEZONE',
    'TZID:UTC',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0000',
    'TZOFFSETTO:+0000',
    'TZNAME:UTC',
    'END:STANDARD',
    'END:VTIMEZONE',
    ...calendar.events.flatMap(eventLines),
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join(CRLF) + CRLF;
}
