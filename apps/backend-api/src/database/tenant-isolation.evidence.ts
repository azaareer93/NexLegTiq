import { documentIn, fileIn } from './tenant-isolation.fixtures';
import type { SeededOffice, TenantResource } from './tenant-isolation.matrix';
import type { PrismaClient } from '../generated/prisma/client';

const claimOn = (db: PrismaClient, { officeId }: SeededOffice, fileId: string) =>
  db.fileClaim.create({ data: { officeId, fileId, kind: 'CLAIM', text: 'Isolation claim' } });

/** Claims and evidence suggestions (D-281) are nested under their file; HTTP isolation is in evidence.int.spec.ts. */
export const EVIDENCE_RESOURCES: readonly TenantResource[] = [
  {
    model: 'FileClaim',
    create: async (db, office) => claimOn(db, office, (await fileIn(db, office)).id),
    update: { text: 'Renamed' },
  },
  {
    model: 'EvidenceSuggestion',
    create: async (db, office) => {
      const { id: documentId, fileId } = await documentIn(db, office);
      return db.evidenceSuggestion.create({
        data: {
          officeId: office.officeId,
          fileId,
          claimId: (await claimOn(db, office, fileId)).id,
          kind: 'SUPPORT',
          documentId,
          versionNumber: 1,
          excerpt: 'Isolation excerpt',
          strength: 'WEAK',
          rationale: 'Isolation',
          language: 'EN',
          provider: 'fake',
          model: 'fake-1',
          promptVersion: 'evidence-suggestions.v1',
          createdById: office.userId,
        },
      });
    },
    update: { rationale: 'Renamed' },
  },
];
