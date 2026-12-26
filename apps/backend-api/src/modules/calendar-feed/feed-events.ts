import { FEED_COPY } from './calendar-feed-copy';
import type { IcsEvent } from './ics-writer';
import type { SessionType, UiLanguage } from '../../generated/prisma/enums';

/** What the feed reads of a session (the select in CalendarFeedReader). */
export interface FeedSessionRow {
  readonly id: string;
  readonly sessionType: SessionType;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly courtRoom: string | null;
  readonly updatedAt: Date;
  readonly court: {
    readonly nameAr: string;
    readonly nameEn: string | null;
    readonly city: string | null;
  } | null;
  readonly file: {
    readonly id: string;
    readonly fileNumber: string;
    readonly title: string;
    /** The primary client, read only when the user opted in to client names. */
    readonly clients?: readonly { readonly client: { readonly displayName: string } }[];
  };
}

export interface FeedTaskRow {
  readonly id: string;
  readonly title: string;
  readonly dueDate: Date;
  readonly updatedAt: Date;
  readonly file: { readonly id: string; readonly fileNumber: string } | null;
}

export interface FeedOptions {
  readonly language: UiLanguage;
  readonly includeClientNames: boolean;
  /** The office app's origin, for the "open" link in each description. */
  readonly appUrl: string;
}

const SEP = ' · ';
const join = (parts: readonly (string | null | undefined)[]) =>
  parts.filter((part): part is string => Boolean(part?.trim())).join(SEP);

/**
 * A hearing: `<type> · <file number> · <court>` (+ ` · <primary client>` only when opted in, D-286). The file's title
 * can name the client, so it too appears only with that opt-in.
 */
export function sessionEvent(row: FeedSessionRow, options: FeedOptions): IcsEvent {
  const copy = FEED_COPY[options.language];
  const court = courtName(row.court, options.language);
  const client = options.includeClientNames ? row.file.clients?.[0]?.client.displayName : undefined;
  const location = join([
    court,
    row.court?.city,
    row.courtRoom ? `${copy.room} ${row.courtRoom}` : null,
  ]);
  const link = `${options.appUrl}/cases/${row.file.id}?tab=sessions`;
  return {
    uid: `session-${row.id}@nexlegtiq`,
    start: row.startsAt,
    ...(row.endsAt ? { end: row.endsAt } : {}),
    summary: join([copy.sessionType[row.sessionType], row.file.fileNumber, court, client]),
    ...(location ? { location } : {}),
    description: [
      join([
        `${copy.file} ${row.file.fileNumber}`,
        options.includeClientNames ? row.file.title : null,
      ]),
      `${copy.open}: ${link}`,
    ].join('\n'),
    modifiedAt: row.updatedAt,
  };
}

/** The court in the user's language; a court without an English name keeps its Arabic one. */
function courtName(court: FeedSessionRow['court'], language: UiLanguage): string | null {
  if (!court) return null;
  return language === 'EN' ? (court.nameEn ?? court.nameAr) : court.nameAr;
}

/** An open task's due date as an all-day event: `<Task due> · <title>` (the user's own words, D-286). */
export function taskEvent(row: FeedTaskRow, options: FeedOptions): IcsEvent {
  const copy = FEED_COPY[options.language];
  const link = row.file
    ? `${options.appUrl}/cases/${row.file.id}?tab=tasks`
    : `${options.appUrl}/tasks`;
  return {
    uid: `task-${row.id}@nexlegtiq`,
    start: row.dueDate,
    allDay: true,
    summary: join([copy.taskDue, row.title]),
    description: [row.file ? `${copy.file} ${row.file.fileNumber}` : null, `${copy.open}: ${link}`]
      .filter(Boolean)
      .join('\n'),
    modifiedAt: row.updatedAt,
  };
}
