import { Injectable } from '@nestjs/common';
import { MAX_FILE_CLAIMS } from '@nexlegtiq/shared-contracts';
import type {
  CreateFileClaimRequest,
  FileClaim,
  UpdateFileClaimRequest,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { ResourceNotFoundException, ValidationException } from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { lockFile } from '../file-participants/file-lock';
import { CaseAccessService } from '../legal-files/case-access.service';

const CLAIM_SELECT = {
  id: true,
  fileId: true,
  kind: true,
  text: true,
  createdAt: true,
  updatedAt: true,
} as const;

type ClaimRow = Omit<FileClaim, 'createdAt' | 'updatedAt'> & { createdAt: Date; updatedAt: Date };

const toClaim = (row: ClaimRow): FileClaim => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * A file's claims and defences (D-281): read with a visible file, written with edit rights on a file that is not
 * archived. Every change is audited without the text (it is case content; the row is the record), like notes (D-154).
 * Deleting a claim deletes its evidence suggestions.
 */
@Injectable()
export class FileClaimsService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly access: CaseAccessService,
    private readonly audit: AuditService,
  ) {}

  async list(fileId: string): Promise<FileClaim[]> {
    await this.access.assertFileAccess(fileId, 'read');
    const rows = await this.prisma.db.fileClaim.findMany({
      where: { fileId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_FILE_CLAIMS,
      select: CLAIM_SELECT,
    });
    return rows.map(toClaim);
  }

  async create(fileId: string, input: CreateFileClaimRequest): Promise<FileClaim> {
    const officeId = this.officeId();
    await this.access.assertFileAccess(fileId, 'write');
    return this.uow.run(async (tx) => {
      // Locked, so two requests cannot both pass the count.
      await lockFile(tx, officeId, fileId);
      if ((await tx.fileClaim.count({ where: { fileId } })) >= MAX_FILE_CLAIMS) {
        throw new ValidationException([{ field: 'text', message: 'validation.tooManyClaims' }]);
      }
      const row = await tx.fileClaim.create({
        data: { officeId, fileId, kind: input.kind, text: input.text },
        select: CLAIM_SELECT,
      });
      await this.audit.log(tx, {
        entityType: 'FileClaim',
        entityId: row.id,
        action: 'CREATE',
        newValues: { fileId, kind: row.kind },
      });
      return toClaim(row);
    });
  }

  async update(fileId: string, claimId: string, input: UpdateFileClaimRequest): Promise<FileClaim> {
    if (input.kind === undefined && input.text === undefined) {
      throw new ValidationException([{ field: 'text', message: 'validation.required' }]);
    }
    const officeId = this.officeId();
    await this.access.assertFileAccess(fileId, 'write');
    return this.uow.run(async (tx) => {
      await lockFile(tx, officeId, fileId);
      const before = await tx.fileClaim.findFirst({
        where: { id: claimId, fileId },
        select: CLAIM_SELECT,
      });
      if (!before) throw new ResourceNotFoundException();
      const kind = input.kind ?? before.kind;
      const textChanged = input.text !== undefined && input.text !== before.text;
      if (kind === before.kind && !textChanged) return toClaim(before);
      const row = await tx.fileClaim.update({
        where: { id: claimId },
        data: { kind, ...(textChanged ? { text: input.text } : {}) },
        select: CLAIM_SELECT,
      });
      // Suggestions were about the old text: only what a user accepted stays.
      if (textChanged) {
        await tx.evidenceSuggestion.deleteMany({
          where: { claimId, status: { not: 'ACCEPTED' } },
        });
      }
      await this.audit.log(tx, {
        entityType: 'FileClaim',
        entityId: claimId,
        action: 'UPDATE',
        oldValues: { fileId, kind: before.kind },
        newValues: { kind, ...(textChanged ? { textChanged: true } : {}) },
      });
      return toClaim(row);
    });
  }

  async remove(fileId: string, claimId: string): Promise<void> {
    const officeId = this.officeId();
    await this.access.assertFileAccess(fileId, 'write');
    await this.uow.run(async (tx) => {
      await lockFile(tx, officeId, fileId);
      const row = await tx.fileClaim.findFirst({
        where: { id: claimId, fileId },
        select: { kind: true, _count: { select: { suggestions: true } } },
      });
      if (!row) throw new ResourceNotFoundException();
      await tx.fileClaim.delete({ where: { id: claimId } });
      await this.audit.log(tx, {
        entityType: 'FileClaim',
        entityId: claimId,
        action: 'DELETE',
        oldValues: { fileId, kind: row.kind, suggestions: row._count.suggestions },
      });
    });
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office caller in the request context');
    return officeId;
  }
}
