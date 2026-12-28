import { randomUUID } from 'node:crypto';

import { fileIn } from './tenant-isolation.fixtures';
import type { SeededOffice, TenantResource } from './tenant-isolation.matrix';
import type { PrismaClient } from '../generated/prisma/client';
import { newEmailToken } from '../modules/email-ingestion/email-address';

const emailIn = async (db: PrismaClient, office: SeededOffice) =>
  db.ingestedEmail.create({
    data: {
      officeId: office.officeId,
      fileId: (await fileIn(db, office)).id,
      messageId: `${randomUUID()}@isolation.test`,
      fromAddress: 'sender@isolation.test',
      subject: 'Isolation',
      bodyText: 'Isolation',
    },
  });

/** Email intake (D-300); its HTTP isolation is in email-ingestion.int.spec.ts. */
export const EMAIL_INGESTION_RESOURCES: readonly TenantResource[] = [
  {
    model: 'FileEmailAddress',
    create: async (db, office) =>
      db.fileEmailAddress.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          token: newEmailToken(),
        },
      }),
    update: { rotatedAt: new Date() },
  },
  { model: 'IngestedEmail', create: emailIn, update: { subject: 'Changed' } },
  {
    model: 'IngestedEmailAttachment',
    create: async (db, office) =>
      db.ingestedEmailAttachment.create({
        data: {
          officeId: office.officeId,
          emailId: (await emailIn(db, office)).id,
          originalFilename: 'isolation.exe',
          sizeBytes: 10,
          status: 'SKIPPED',
          skipReason: 'VAL-005',
        },
      }),
    update: { originalFilename: 'changed.exe' },
  },
];
