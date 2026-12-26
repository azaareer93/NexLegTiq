import type { PortalMessage, PortalMessageQuery } from '@nexlegtiq/shared-contracts';

import { CipherContexts } from '../../common/crypto/cipher-contexts';
import type { FieldCipher } from '../../common/crypto/field-cipher';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';

/** One email and one in-app notification per thread and side at most every 15 minutes (D-280). */
export const NOTIFY_WINDOW_MS = 15 * 60 * 1000;

export const MESSAGE_SELECT = {
  id: true,
  threadId: true,
  body: true,
  readAt: true,
  createdAt: true,
  senderUserId: true,
  senderUser: { select: { fullName: true } },
  senderClientUser: { select: { fullName: true } },
} as const satisfies Prisma.PortalMessageSelect;
export type MessageRow = Prisma.PortalMessageGetPayload<{ select: typeof MESSAGE_SELECT }>;

type Reader = Pick<ScopedTransaction, 'portalMessage'>;

/** A message as both sides see it: decrypted, the sender named, which side wrote it. */
export function toMessage(cipher: FieldCipher, officeId: string, row: MessageRow): PortalMessage {
  const fromOffice = row.senderUserId !== null;
  return {
    id: row.id,
    body: cipher.decrypt(row.body, CipherContexts.portalMessage(officeId, row.threadId, row.id)),
    side: fromOffice ? 'OFFICE' : 'CLIENT',
    senderName: (fromOffice ? row.senderUser?.fullName : row.senderClientUser?.fullName) ?? '',
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  };
}

/** A thread's messages, newest first, by cursor (ids are UUID v7: id order is creation order). */
export async function readPage(
  db: Reader,
  cipher: FieldCipher,
  officeId: string,
  threadId: string,
  { cursor, limit }: PortalMessageQuery,
): Promise<{ items: PortalMessage[]; nextCursor: string | null }> {
  const rows = await db.portalMessage.findMany({
    where: { threadId, ...(cursor ? { id: { lt: cursor } } : {}) },
    orderBy: { id: 'desc' },
    take: limit + 1,
    select: MESSAGE_SELECT,
  });
  const page = rows.slice(0, limit);
  return {
    items: page.map((row) => toMessage(cipher, officeId, row)),
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * Whether the thread's portal account still reaches the file: a live grant for the thread's client in this office, and
 * that client still linked to the file (D-158). A revoked or unlinked account's conversation takes no more office messages.
 */
export async function clientStillReaches(
  db: Pick<ScopedTransaction, 'clientPortalAccess' | 'fileClient'>,
  thread: { readonly clientUserId: string; readonly clientId: string; readonly fileId: string },
): Promise<boolean> {
  const [grants, links] = await Promise.all([
    db.clientPortalAccess.count({
      where: { clientUserId: thread.clientUserId, clientId: thread.clientId, revokedAt: null },
    }),
    db.fileClient.count({ where: { fileId: thread.fileId, clientId: thread.clientId } }),
  ]);
  return grants > 0 && links > 0;
}

/** Whether the other side is due a notification: never told, or told longer ago than the batching window. */
export function dueForNotice(lastNotified: Date | null, now: Date): boolean {
  return lastNotified === null || now.getTime() - lastNotified.getTime() >= NOTIFY_WINDOW_MS;
}
