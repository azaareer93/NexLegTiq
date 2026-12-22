import { CalendarFeedController } from './calendar-feed.controller';
import { IcsController } from './ics.controller';

describe('calendar feed controllers', () => {
  it('should hand each route to its service', async () => {
    const feeds = {
      get: jest.fn().mockResolvedValue('get'),
      issue: jest.fn().mockResolvedValue('issue'),
      update: jest.fn().mockResolvedValue('update'),
      revoke: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new CalendarFeedController(feeds as never);
    await expect(controller.get()).resolves.toBe('get');
    await expect(controller.issue({})).resolves.toBe('issue');
    await expect(controller.update({ includeTasks: false })).resolves.toBe('update');
    await expect(controller.revoke()).resolves.toBeUndefined();
    expect(feeds.update).toHaveBeenCalledWith({ includeTasks: false });

    const reader = { read: jest.fn().mockResolvedValue('BEGIN:VCALENDAR') };
    await expect(new IcsController(reader as never).feed('abc.ics')).resolves.toBe(
      'BEGIN:VCALENDAR',
    );
    expect(reader.read).toHaveBeenCalledWith('abc.ics');
  });
});
