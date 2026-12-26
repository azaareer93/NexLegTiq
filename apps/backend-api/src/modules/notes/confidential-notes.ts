import type { Role, UserId } from '@nexlegtiq/shared-types';

import { assignedFilesWhere } from '../../common/rbac/case-scope';
import type { ScopedTransaction } from '../../database/unit-of-work';

/**
 * Whether the caller may read a file's confidential notes, written or spoken (D-154, D-291): the office manager or
 * someone assigned to the file — not a senior lawyer or admin who merely sees every file.
 */
export async function seesConfidentialNotes(
  db: Pick<ScopedTransaction, 'legalFile'>,
  { userId, role }: { readonly userId: string; readonly role: Role },
  fileId: string,
): Promise<boolean> {
  if (role === 'OFFICE_MANAGER') return true;
  const assigned = await db.legalFile.count({
    where: { AND: [{ id: fileId }, assignedFilesWhere(userId as UserId)] },
  });
  return assigned > 0;
}
