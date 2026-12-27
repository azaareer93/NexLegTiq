import { Readable } from 'node:stream';

import type { ZipFile } from 'yazl';

import { ResourceNotFoundException } from '../../common/errors/app.exception';
import type { StorageService } from '../../common/storage/storage.service';
import type { PrismaService } from '../../database/prisma.service';

export interface ManifestEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly rows?: number;
}

/** A path segment safe in every ZIP tool: no separators, no control characters, at most 120 characters. */
export const segment = (name: string) =>
  [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .trim()
    .slice(0, 120) || '_';

/** Voice notes that passed their scan, under `voice-notes/<file number>/<id>-<name>` (D-291). */
export async function addVoiceNotes(
  zip: ZipFile,
  manifest: ManifestEntry[],
  db: Pick<PrismaService['db'], 'voiceNote'>,
  storage: StorageService,
): Promise<void> {
  const notes = await db.voiceNote.findMany({
    where: { status: 'READY' },
    select: {
      id: true,
      originalFilename: true,
      storageKey: true,
      checksumSha256: true,
      sizeBytes: true,
      file: { select: { fileNumber: true } },
    },
  });
  for (const note of notes) {
    const path = `voice-notes/${segment(note.file.fileNumber)}/${note.id}-${segment(note.originalFilename)}`;
    zip.addReadStreamLazy(path, (callback) => {
      storage.getStream(note.storageKey).then(
        (stream) => callback(null, stream),
        (error: unknown) =>
          // Deleted while the export was being built (voice notes are hard deleted): an empty entry, not a failed export.
          error instanceof ResourceNotFoundException
            ? callback(null, Readable.from([]))
            : callback(error as Error, undefined as never),
      );
    });
    manifest.push({ path, sha256: note.checksumSha256, bytes: Number(note.sizeBytes) });
  }
}
