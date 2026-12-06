import { fileIn, portalAccessIn } from './tenant-isolation.fixtures';
import type { SeededOffice, TenantResource } from './tenant-isolation.matrix';
import type { PrismaClient } from '../generated/prisma/client';

/** A portal conversation (D-280) on a new file, opened by a new portal account. */
async function portalThreadIn(db: PrismaClient, office: SeededOffice) {
  const access = await portalAccessIn(db, office);
  return db.portalThread.create({
    data: {
      officeId: office.officeId,
      fileId: (await fileIn(db, office)).id,
      clientId: access.clientId,
      clientUserId: access.clientUserId,
    },
  });
}

/** Portal messaging tenant models (D-280), apart from the fixtures file to keep it short. */
export const PORTAL_MESSAGE_RESOURCES: readonly TenantResource[] = [
  { model: 'PortalThread', create: portalThreadIn, update: { status: 'OPEN' } },
  {
    model: 'PortalMessage',
    create: async (db, office) => {
      const thread = await portalThreadIn(db, office);
      return db.portalMessage.create({
        data: {
          officeId: office.officeId,
          threadId: thread.id,
          senderClientUserId: thread.clientUserId,
          body: 'v1:isolation',
        },
      });
    },
    update: { readAt: new Date() },
  },
];
