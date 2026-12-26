import { sessionEvent, taskEvent } from './feed-events';
import type { FeedOptions, FeedSessionRow } from './feed-events';

const AT = new Date('2026-12-22T07:30:00.000Z');
const row: FeedSessionRow = {
  id: 's1',
  sessionType: 'HEARING',
  startsAt: AT,
  endsAt: null,
  courtRoom: '3',
  updatedAt: AT,
  court: { nameAr: 'محكمة صلح رام الله', nameEn: 'Ramallah Magistrate Court', city: 'Ramallah' },
  file: {
    id: 'f1',
    fileNumber: '2026-LIT-00001',
    title: 'Ahmad v. Bank',
    clients: [{ client: { displayName: 'Ahmad Saleh' } }],
  },
};
const en: FeedOptions = { language: 'EN', includeClientNames: false, appUrl: 'https://app.test' };

describe('calendar feed events (D-286)', () => {
  it('should title a hearing with type, file number and court, and keep client data out by default', () => {
    const event = sessionEvent(row, en);
    expect(event).toMatchObject({
      uid: 'session-s1@nexlegtiq',
      start: AT,
      summary: 'Hearing · 2026-LIT-00001 · Ramallah Magistrate Court',
      location: 'Ramallah Magistrate Court · Ramallah · Room 3',
      description: 'File 2026-LIT-00001\nOpen in NexLegTiq: https://app.test/cases/f1?tab=sessions',
    });
    expect(JSON.stringify(event)).not.toMatch(/Ahmad/);
    expect(event).not.toHaveProperty('end');
  });

  it('should add the primary client and the file title only when opted in', () => {
    const event = sessionEvent(row, { ...en, includeClientNames: true });
    expect(event.summary).toBe(
      'Hearing · 2026-LIT-00001 · Ramallah Magistrate Court · Ahmad Saleh',
    );
    expect(event.description).toContain('File 2026-LIT-00001 · Ahmad v. Bank');
  });

  it('should write Arabic text and the Arabic court name for an Arabic user', () => {
    const event = sessionEvent(
      { ...row, sessionType: 'APPEAL_HEARING', endsAt: new Date(AT.getTime() + 1) },
      { ...en, language: 'AR' },
    );
    expect(event.summary).toBe('جلسة استئناف · 2026-LIT-00001 · محكمة صلح رام الله');
    expect(event.end).toEqual(new Date(AT.getTime() + 1));
  });

  it('should fall back to the Arabic court name and handle a hearing without a court', () => {
    const noEnglish = sessionEvent(
      { ...row, court: { nameAr: 'محكمة', nameEn: null, city: null } },
      en,
    );
    expect(noEnglish.summary).toBe('Hearing · 2026-LIT-00001 · محكمة');
    const noCourt = sessionEvent({ ...row, court: null }, en);
    expect(noCourt.summary).toBe('Hearing · 2026-LIT-00001');
    expect(noCourt.location).toBe('Room 3');
    const nothing = sessionEvent({ ...row, court: null, courtRoom: null }, en);
    expect(nothing).not.toHaveProperty('location');
  });

  it('should make an all-day event of a task, linking its file or the task list', () => {
    const due = new Date('2026-12-24T00:00:00.000Z');
    const onFile = taskEvent(
      {
        id: 't1',
        title: 'File the brief',
        dueDate: due,
        updatedAt: AT,
        file: { id: 'f1', fileNumber: '2026-LIT-00001' },
      },
      en,
    );
    expect(onFile).toMatchObject({
      uid: 'task-t1@nexlegtiq',
      allDay: true,
      start: due,
      summary: 'Task due · File the brief',
      description: 'File 2026-LIT-00001\nOpen in NexLegTiq: https://app.test/cases/f1?tab=tasks',
    });
    const loose = taskEvent(
      { id: 't2', title: 'Renew licence', dueDate: due, updatedAt: AT, file: null },
      {
        ...en,
        language: 'AR',
      },
    );
    expect(loose.summary).toBe('موعد مهمة · Renew licence');
    expect(loose.description).toBe('فتح في NexLegTiq: https://app.test/tasks');
  });
});
