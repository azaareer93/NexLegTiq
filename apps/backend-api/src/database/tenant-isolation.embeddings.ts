import { randomUUID } from 'node:crypto';

import { documentIn, fileIn } from './tenant-isolation.fixtures';
import type { TenantResource } from './tenant-isolation.matrix';

/**
 * Embeddings (D-271): no endpoint yet; the nearest-neighbour query across offices is checked in embeddings.int.spec.ts.
 * The vector itself is written by raw SQL; isolation is about the row.
 */
export const EMBEDDING_RESOURCES: readonly TenantResource[] = [
  {
    model: 'DocumentChunk',
    create: async (db, office) =>
      db.documentChunk.create({
        data: {
          officeId: office.officeId,
          documentId: (await documentIn(db, office)).id,
          versionNumber: 1,
          chunkIndex: 0,
          charStart: 0,
          charEnd: 10,
          model: 'fake-embedding',
        },
      }),
    update: { charEnd: 20 },
  },
  {
    model: 'FileEmbedding',
    create: async (db, office) =>
      db.fileEmbedding.create({
        data: {
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          model: 'fake-embedding',
          sourceHash: '0'.repeat(64),
        },
      }),
    update: { sourceHash: '1'.repeat(64) },
  },
  // A generation job (D-283), kept here with the other rows derived from documents; HTTP isolation in
  // generated-documents.int.spec.ts.
  {
    model: 'GeneratedDocument',
    create: async (db, office) =>
      db.generatedDocument.create({
        data: {
          id: randomUUID(),
          officeId: office.officeId,
          fileId: (await fileIn(db, office)).id,
          templateId: randomUUID(),
          templateName: 'Isolation template',
          templateUpdatedAt: new Date(),
          language: 'AR',
          format: 'PDF',
          createdById: office.userId,
        },
      }),
    update: { templateName: 'Renamed' },
  },
];
