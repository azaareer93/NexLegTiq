import { documentIn } from './tenant-isolation.fixtures';
import type { TenantResource } from './tenant-isolation.matrix';

/** Contract analyses (D-282): their HTTP isolation (another office → 404) is in contract-analysis.int.spec.ts. */
export const CONTRACT_ANALYSIS_RESOURCES: readonly TenantResource[] = [
  {
    model: 'ContractAnalysis',
    create: async (db, office) => {
      const document = await documentIn(db, office);
      return db.contractAnalysis.create({
        data: {
          officeId: office.officeId,
          documentId: document.id,
          fileId: document.fileId,
          versionNumber: 1,
          language: 'EN',
          jurisdiction: 'PALESTINE',
          riskScore: 10,
          riskLevel: 'LOW',
          provider: 'fake',
          model: 'fake-1',
          promptVersion: 'contract-analysis.v1',
          createdById: office.userId,
        },
      });
    },
    update: { riskScore: 99 },
  },
];
