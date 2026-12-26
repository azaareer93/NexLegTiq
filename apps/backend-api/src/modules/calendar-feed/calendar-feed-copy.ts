import type { SessionType, UiLanguage } from '../../generated/prisma/enums';

interface FeedCopy {
  readonly calendarName: string;
  readonly sessionType: Readonly<Record<SessionType, string>>;
  readonly taskDue: string;
  readonly file: string;
  readonly room: string;
  readonly open: string;
}

/**
 * Event text of the calendar feed in the user's language (D-286). The same words as `enums.sessionType` in shared-i18n;
 * kept here like the email copy, because the API does not load the UI dictionaries.
 */
export const FEED_COPY: Readonly<Record<UiLanguage, FeedCopy>> = {
  AR: {
    calendarName: 'جلساتي — NexLegTiq',
    sessionType: {
      HEARING: 'جلسة',
      MEDIATION: 'وساطة',
      ARBITRATION: 'تحكيم',
      PRE_TRIAL: 'جلسة تمهيدية',
      STATUS_CONFERENCE: 'جلسة متابعة',
      APPEAL_HEARING: 'جلسة استئناف',
      JUDGMENT_PRONOUNCEMENT: 'النطق بالحكم',
    },
    taskDue: 'موعد مهمة',
    file: 'الملف',
    room: 'القاعة',
    open: 'فتح في NexLegTiq',
  },
  EN: {
    calendarName: 'My hearings — NexLegTiq',
    sessionType: {
      HEARING: 'Hearing',
      MEDIATION: 'Mediation',
      ARBITRATION: 'Arbitration',
      PRE_TRIAL: 'Pre-trial',
      STATUS_CONFERENCE: 'Status conference',
      APPEAL_HEARING: 'Appeal hearing',
      JUDGMENT_PRONOUNCEMENT: 'Judgment pronouncement',
    },
    taskDue: 'Task due',
    file: 'File',
    room: 'Room',
    open: 'Open in NexLegTiq',
  },
};
