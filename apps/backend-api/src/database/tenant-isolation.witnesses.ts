import { statementIn, witnessIn } from './tenant-isolation.fixtures';
import type { TenantResource } from './tenant-isolation.matrix';

/** Witnesses are nested under their file; their HTTP isolation is in witnesses.int.spec.ts. */
export const WITNESS_RESOURCES: readonly TenantResource[] = [
  { model: 'Witness', create: witnessIn, update: { fullName: 'Renamed' } },
  { model: 'WitnessStatement', create: statementIn, update: { isUnderOath: true } },
];
