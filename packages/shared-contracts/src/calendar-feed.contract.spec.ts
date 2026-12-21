import {
  IssueCalendarFeedSchema,
  IssuedCalendarFeedSchema,
  UpdateCalendarFeedSchema,
} from './calendar-feed.contract.js';

const TOKEN = 'a'.repeat(43);
const feed = {
  active: true,
  includeTasks: true,
  includeClientNames: false,
  createdAt: '2026-12-21T10:00:00.000Z',
  lastFetchedAt: null,
};

describe('calendar feed contracts', () => {
  it('should accept the feed path only in the issued shape', () => {
    expect(
      IssuedCalendarFeedSchema.safeParse({ ...feed, path: `/api/v1/ics/${TOKEN}.ics` }).success,
    ).toBe(true);
    expect(
      IssuedCalendarFeedSchema.safeParse({ ...feed, path: `/api/v1/ics/${TOKEN}` }).success,
    ).toBe(false);
    expect(
      IssuedCalendarFeedSchema.safeParse({ ...feed, path: 'https://evil.test/x.ics' }).success,
    ).toBe(false);
  });

  it('should let a new link take no options', () => {
    expect(IssueCalendarFeedSchema.parse({})).toEqual({});
  });

  it('should refuse an empty change and a non-boolean option', () => {
    expect(UpdateCalendarFeedSchema.safeParse({}).error?.issues[0]?.message).toBe(
      'validation.required',
    );
    expect(UpdateCalendarFeedSchema.safeParse({ includeTasks: 'yes' }).success).toBe(false);
    expect(UpdateCalendarFeedSchema.parse({ includeClientNames: true })).toEqual({
      includeClientNames: true,
    });
  });
});
