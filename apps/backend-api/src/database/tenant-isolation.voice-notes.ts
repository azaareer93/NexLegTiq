import { randomUUID } from 'node:crypto';

import { fileIn } from './tenant-isolation.fixtures';
import type { TenantResource } from './tenant-isolation.matrix';

/** Voice notes (D-291) are nested under their file; their HTTP isolation is in voice-notes.int.spec.ts. */
export const VOICE_NOTE_RESOURCES: readonly TenantResource[] = [
  {
    model: 'VoiceNote',
    create: async (db, office) =>
      db.voiceNote.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          authorId: office.userId,
          originalFilename: 'isolation.webm',
          mimeType: 'audio/webm',
          sizeBytes: 10,
          checksumSha256: 'a'.repeat(64),
          storageKey: `${office.officeId}/isolation/${randomUUID()}.webm`,
        },
      }),
    update: { durationSeconds: 5 },
  },
];
