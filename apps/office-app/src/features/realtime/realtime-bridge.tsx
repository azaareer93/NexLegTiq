import { useEffect } from 'react';

import { startRealtime } from './realtime';
import { useInvalidateOn } from './use-realtime';

/**
 * Mounted once inside the signed-in shell: opens the socket and refreshes what each event makes stale, app-wide. Keys are
 * prefixes (a feature's `all` key), so a list or detail cached by any page refetches; nothing cached, nothing fetched.
 */
export function RealtimeBridge(): null {
  useEffect(() => startRealtime(), []);
  useInvalidateOn('task.assigned', () => [['tasks'], ['dashboard']]);
  useInvalidateOn('task.updated', () => [['tasks'], ['dashboard']]);
  useInvalidateOn('session.scheduled', ({ fileId }) => [
    ['sessions'],
    ['cases', 'detail', fileId],
    ['dashboard'],
  ]);
  useInvalidateOn('session.reminder', ({ sessionId }) => [['sessions', 'detail', sessionId]]);
  useInvalidateOn('document.processed', ({ fileId }) => [
    ['documents'],
    ['cases', 'detail', fileId],
    ['dashboard'],
  ]);
  useInvalidateOn('document.summary.ready', ({ documentId }) => [
    ['documents', 'detail', documentId],
    ['ai'],
  ]);
  useInvalidateOn('session.summary.ready', () => [['ai']]);
  useInvalidateOn('ai.job.completed', () => [['ai']]);
  useInvalidateOn('ai.job.failed', () => [['ai']]);
  // A client wrote on the portal (D-280): the file's conversations and their unread counts.
  useInvalidateOn('portal.message', ({ fileId }) => [
    ['cases', 'detail', fileId, 'portal-threads'],
  ]);
  useInvalidateOn('notification', () => [['notifications']]);
  return null;
}
