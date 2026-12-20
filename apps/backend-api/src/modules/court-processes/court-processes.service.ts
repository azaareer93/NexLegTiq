import { Injectable } from '@nestjs/common';
import type {
  CourtProcess,
  CourtProcessQuery,
  UpdateCourtProcessRequest,
} from '@nexlegtiq/shared-contracts';

import { libraryStepsOf, withIds } from './process-steps';
import { AuditService } from '../../common/audit/audit.service';
import { changes } from '../../common/audit/changes';
import {
  PermissionDeniedException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { LocalCourtProcess, Prisma } from '../../generated/prisma/client';
import { assertOfficeFileType } from '../legal-file-types/file-type-refs';

export const PROCESS_ORDER = [
  { nameEn: 'asc' as const },
  { id: 'asc' as const },
] satisfies Prisma.LocalCourtProcessOrderByWithRelationInput[];

export const toCourtProcess = (row: LocalCourtProcess): CourtProcess => ({
  id: row.id,
  isPlatform: row.officeId === null,
  jurisdiction: row.jurisdiction,
  courtType: row.courtType,
  fileType: row.fileType,
  nameAr: row.nameAr,
  nameEn: row.nameEn,
  isActive: row.isActive,
  steps: libraryStepsOf(row.steps),
  updatedAt: row.updatedAt.toISOString(),
});

/** The scalar fields as audited; steps are audited by count (their text is in the row). */
export const auditable = (row: LocalCourtProcess) => ({
  courtType: row.courtType,
  fileType: row.fileType,
  nameAr: row.nameAr,
  nameEn: row.nameEn,
  isActive: row.isActive,
});

/** The update's data and its audit values; `steps` replace the old ones, the step ids the caller sent are kept. */
export function processChange(before: LocalCourtProcess, body: UpdateCourtProcessRequest) {
  const { steps, ...fields } = body;
  const { old, next } = changes(auditable(before), fields);
  const data: Prisma.LocalCourtProcessUpdateInput = { ...next };
  if (steps) {
    const stored = withIds(steps);
    if (JSON.stringify(stored) !== JSON.stringify(libraryStepsOf(before.steps))) {
      data.steps = stored;
      old['steps'] = libraryStepsOf(before.steps).length;
      next['steps'] = stored.length;
    }
  }
  return { data, old, next };
}

/**
 * The office's court process library (MVP-192, D-273): the active platform processes of its country and its own copies.
 * Platform rows are read-only to offices (403 AUTH-100); another office's copy is 404 (the tenant extension never
 * returns it). Offices copy a process to edit it.
 */
@Injectable()
export class CourtProcessesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly audit: AuditService,
  ) {}

  async list(query: CourtProcessQuery): Promise<CourtProcess[]> {
    const jurisdiction = await this.jurisdiction();
    const rows = await this.prisma.db.localCourtProcess.findMany({
      where: {
        jurisdiction,
        ...(query.courtType && { courtType: query.courtType }),
        AND: [
          // Platform rows while active; the office's own copies always, so a deactivated one can be turned back on.
          { OR: [{ officeId: null, isActive: true }, { officeId: { not: null } }] },
          ...(query.fileType ? [{ OR: [{ fileType: null }, { fileType: query.fileType }] }] : []),
        ],
      },
      orderBy: PROCESS_ORDER,
    });
    return rows.map(toCourtProcess);
  }

  async get(id: string): Promise<CourtProcess> {
    return toCourtProcess(await this.find(this.prisma.db, id));
  }

  /** A copy the office owns, of a process of its country it sees (platform or its own), with fresh step ids. */
  async copy(id: string): Promise<CourtProcess> {
    return this.uow.run(async (tx) => {
      const source = await this.find(tx, id);
      if (source.jurisdiction !== (await this.jurisdiction(tx)))
        throw new ResourceNotFoundException();
      const steps = withIds(libraryStepsOf(source.steps).map(({ id: _id, ...step }) => step));
      const created = await tx.localCourtProcess.create({
        data: {
          jurisdiction: source.jurisdiction,
          courtType: source.courtType,
          fileType: source.fileType,
          nameAr: source.nameAr,
          nameEn: source.nameEn,
          steps,
        },
      });
      await this.audit.log(tx, {
        entityType: 'LocalCourtProcess',
        entityId: created.id,
        action: 'CREATE',
        newValues: { ...auditable(created), steps: steps.length, copiedFromId: source.id },
      });
      return toCourtProcess(created);
    });
  }

  async update(id: string, body: UpdateCourtProcessRequest): Promise<CourtProcess> {
    return this.uow.run(async (tx) => {
      const before = await this.own(tx, id);
      if (body.fileType !== undefined) await assertOfficeFileType(tx, body.fileType);
      const { data, old, next } = processChange(before, body);
      if (Object.keys(next).length === 0) return toCourtProcess(before);
      await tx.localCourtProcess.updateMany({ where: { id }, data });
      await this.audit.log(tx, {
        entityType: 'LocalCourtProcess',
        entityId: id,
        action: 'UPDATE',
        oldValues: old,
        newValues: next,
      });
      return toCourtProcess(await this.find(tx, id));
    });
  }

  /** Files that track it keep their snapshot (the tracker's link is cleared, D-273). */
  async remove(id: string): Promise<void> {
    await this.uow.run(async (tx) => {
      const row = await this.own(tx, id);
      await tx.localCourtProcess.deleteMany({ where: { id } });
      await this.audit.log(tx, {
        entityType: 'LocalCourtProcess',
        entityId: id,
        action: 'DELETE',
        oldValues: { ...auditable(row), steps: libraryStepsOf(row.steps).length },
      });
    });
  }

  private async jurisdiction(db: Pick<ScopedTransaction, 'office'> = this.prisma.db) {
    const { jurisdiction } = await db.office.findFirstOrThrow({ select: { jurisdiction: true } });
    return jurisdiction;
  }

  private async find(db: Pick<ScopedTransaction, 'localCourtProcess'>, id: string) {
    const row = await db.localCourtProcess.findFirst({ where: { id } });
    // A deactivated platform row is gone for offices, as in the list (their own copies stay reachable).
    if (!row || (row.officeId === null && !row.isActive)) throw new ResourceNotFoundException();
    return row;
  }

  private async own(tx: ScopedTransaction, id: string) {
    const row = await this.find(tx, id);
    if (row.officeId === null) throw new PermissionDeniedException();
    return row;
  }
}
