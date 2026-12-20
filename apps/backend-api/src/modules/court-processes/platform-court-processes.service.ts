import { Injectable } from '@nestjs/common';
import type {
  AdminCourtProcessQuery,
  CourtProcess,
  CreateCourtProcessRequest,
  UpdateCourtProcessRequest,
} from '@nexlegtiq/shared-contracts';
import type { Jurisdiction } from '@nexlegtiq/shared-types';

import { auditable, PROCESS_ORDER, processChange, toCourtProcess } from './court-processes.service';
import { withIds } from './process-steps';
import type { ClientInfo } from '../../common/context/client-info';
import { ResourceNotFoundException, ValidationException } from '../../common/errors/app.exception';
import { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { PlatformAuditService } from '../platform-auth/platform-audit.service';

type Tx = Prisma.TransactionClient;

/** A file-type code of the country (active or not: the admin may prepare a process before activating its type). */
async function assertCountryFileType(
  tx: Tx,
  jurisdiction: Jurisdiction,
  code: string | null | undefined,
): Promise<void> {
  if (code === null || code === undefined) return;
  if ((await tx.legalFileType.count({ where: { jurisdiction, code } })) !== 1) {
    throw new ValidationException([{ field: 'fileType', message: 'validation.unknownFileType' }]);
  }
}

/**
 * Platform court processes per country for the platform admin (MVP-192, D-273). Never deleted — offices' trackers keep
 * a snapshot anyway, but copies and suggestions follow the row — only deactivated; every change audited.
 * unscoped: global reference data only the platform admin writes (D-080).
 */
@Injectable()
export class PlatformCourtProcessesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: PlatformAuditService,
  ) {}

  async list(query: AdminCourtProcessQuery): Promise<CourtProcess[]> {
    // unscoped: see the class comment.
    const rows = await this.prisma.unscoped().localCourtProcess.findMany({
      where: {
        officeId: null,
        jurisdiction: query.jurisdiction,
        ...(query.courtType && { courtType: query.courtType }),
        ...(query.fileType && { OR: [{ fileType: null }, { fileType: query.fileType }] }),
      },
      orderBy: PROCESS_ORDER,
    });
    return rows.map(toCourtProcess);
  }

  async create(
    body: CreateCourtProcessRequest,
    adminId: string,
    client: ClientInfo,
  ): Promise<CourtProcess> {
    // unscoped: see the class comment.
    return this.prisma.unscoped().$transaction(async (tx) => {
      await assertCountryFileType(tx, body.jurisdiction, body.fileType);
      const steps = withIds(body.steps);
      const created = await tx.localCourtProcess.create({
        data: {
          jurisdiction: body.jurisdiction,
          courtType: body.courtType,
          fileType: body.fileType ?? null,
          nameAr: body.nameAr,
          nameEn: body.nameEn,
          isActive: body.isActive ?? true,
          steps,
        },
      });
      await this.audit.log(
        {
          adminId,
          action: 'COURT_PROCESS_CREATED',
          entityType: 'LocalCourtProcess',
          entityId: created.id,
          newValues: {
            jurisdiction: created.jurisdiction,
            ...auditable(created),
            steps: steps.length,
          },
        },
        client,
        tx,
      );
      return toCourtProcess(created);
    });
  }

  async update(
    id: string,
    body: UpdateCourtProcessRequest,
    adminId: string,
    client: ClientInfo,
  ): Promise<CourtProcess> {
    // unscoped: see the class comment.
    return this.prisma.unscoped().$transaction(async (tx) => {
      const before = await tx.localCourtProcess.findFirst({ where: { id, officeId: null } });
      if (!before) throw new ResourceNotFoundException();
      await assertCountryFileType(tx, before.jurisdiction, body.fileType);
      const { data, old, next } = processChange(before, body);
      if (Object.keys(next).length === 0) return toCourtProcess(before);
      const updated = await tx.localCourtProcess.update({ where: { id }, data });
      await this.audit.log(
        {
          adminId,
          action: 'COURT_PROCESS_UPDATED',
          entityType: 'LocalCourtProcess',
          entityId: id,
          oldValues: old as Prisma.InputJsonObject,
          newValues: next as Prisma.InputJsonObject,
        },
        client,
        tx,
      );
      return toCourtProcess(updated);
    });
  }
}
