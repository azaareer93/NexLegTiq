import ICAL from 'ical.js';

import { dateStamp, escapeText, foldLine, utcStamp, writeCalendar } from './ics-writer';

const START = new Date('2026-12-22T07:30:00.000Z');
const MODIFIED = new Date('2026-12-20T10:00:00.000Z');

function parse(body: string) {
  const calendar = new ICAL.Component(ICAL.parse(body));
  return {
    calendar,
    events: calendar.getAllSubcomponents('vevent').map((event) => new ICAL.Event(event)),
  };
}

describe('ics-writer (D-286)', () => {
  it('should write a calendar a real parser reads back, timed and all-day, in UTC', () => {
    const body = writeCalendar({
      name: 'جلساتي — NexLegTiq',
      timezone: 'Asia/Hebron',
      events: [
        {
          uid: 'session-1@nexlegtiq',
          start: START,
          summary: 'Hearing · 2026-LIT-00001 · Ramallah, Court',
          location: 'Ramallah Court; Room 3',
          description: 'File 2026-LIT-00001\nOpen in NexLegTiq: https://app.test/cases/1',
          modifiedAt: MODIFIED,
        },
        {
          uid: 'task-1@nexlegtiq',
          start: new Date('2026-12-24T00:00:00.000Z'),
          allDay: true,
          summary: 'Task due · قدّم المذكرة',
          modifiedAt: MODIFIED,
        },
      ],
    });
    expect(body.endsWith('\r\n')).toBe(true);
    expect(body.split('\r\n').every((line) => Buffer.byteLength(line, 'utf8') <= 75)).toBe(true);

    const { calendar, events } = parse(body);
    expect(calendar.getFirstPropertyValue('x-wr-calname')).toBe('جلساتي — NexLegTiq');
    expect(calendar.getFirstSubcomponent('vtimezone')?.getFirstPropertyValue('tzid')).toBe('UTC');
    const [hearing, task] = events as [ICAL.Event, ICAL.Event];
    expect(hearing.uid).toBe('session-1@nexlegtiq');
    expect(hearing.summary).toBe('Hearing · 2026-LIT-00001 · Ramallah, Court');
    expect(hearing.location).toBe('Ramallah Court; Room 3');
    expect(hearing.description).toBe(
      'File 2026-LIT-00001\nOpen in NexLegTiq: https://app.test/cases/1',
    );
    expect(hearing.startDate.toJSDate().toISOString()).toBe(START.toISOString());
    // No end given: one hour.
    expect(hearing.endDate.toJSDate().toISOString()).toBe('2026-12-22T08:30:00.000Z');
    expect(task.startDate.isDate).toBe(true);
    expect(task.startDate.toString()).toBe('2026-12-24');
    expect(task.endDate.toString()).toBe('2026-12-25');
    expect(task.summary).toBe('Task due · قدّم المذكرة');
  });

  it('should keep an end after the start and ignore one that is not', () => {
    const later = new Date('2026-12-22T09:00:00.000Z');
    const body = writeCalendar({
      name: 'x',
      timezone: 'UTC',
      events: [
        { uid: 'a', start: START, end: later, summary: 'a', modifiedAt: MODIFIED },
        { uid: 'b', start: START, end: START, summary: 'b', modifiedAt: MODIFIED },
      ],
    });
    const [a, b] = parse(body).events as [ICAL.Event, ICAL.Event];
    expect(a.endDate.toJSDate().toISOString()).toBe(later.toISOString());
    expect(b.endDate.toJSDate().toISOString()).toBe('2026-12-22T08:30:00.000Z');
  });

  it('should escape TEXT values and drop control characters', () => {
    expect(escapeText('a\\b;c,d\r\ne\nf\u0007')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
  });

  it('should fold long lines at 75 octets without splitting an Arabic letter', () => {
    const line = `SUMMARY:${'ج'.repeat(100)}`;
    const folded = foldLine(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((part) => Buffer.byteLength(part, 'utf8') <= 75)).toBe(true);
    expect(parts.map((part, i) => (i === 0 ? part : part.slice(1))).join('')).toBe(line);
    expect(foldLine('SHORT')).toBe('SHORT');
  });

  it('should format UTC instants and dates', () => {
    expect(utcStamp(new Date('2027-01-02T03:04:05.000Z'))).toBe('20270102T030405Z');
    expect(dateStamp(new Date('2027-01-02T00:00:00.000Z'))).toBe('20270102');
  });
});
