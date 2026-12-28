import { Injectable } from '@nestjs/common';
import type { FileEmailAddress } from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import { fileEmailAddress, newEmailToken } from './email-address';
import { AuditService } from '../../common/audit/audit.service';
import type { RequestContext } from '../../common/context/request-context';
import { PermissionDeniedException } from '../../common/errors/app.exception';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import { Prisma } from '../../generated/prisma/client';
import { CaseAccessService } from '../legal-files/case-access.service';

const OFF: FileEmailAddress = { enabled: false, address: null, rotatedAt: null, canRotate: false };

/**
 * A file's inbound address (MVP-198, D-300). Anyone who reads the file sees it; it is made the first time someone looks
 * (its token is random, so making it is harmless). Only the OM may replace it: the old address stops at once, and mail
 * sent to it is refused (406) from then on.
 */
@Injectable()
export class FileEmailAddressService {
  constructor(
    private readonly cls: ClsService<RequestContext>,
    private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly access: CaseAccessService,
    private readonly audit: AuditService,
  ) {}

  async get(fileId: string): Promise<FileEmailAddress> {
    const domain = this.config.inboundEmail?.domain;
    await this.access.assertFileAccess(fileId, 'read');
    if (!domain) return OFF;
    const existing = await this.prisma.db.fileEmailAddress.findFirst({ where: { fileId } });
    const row = existing ?? (await this.create(fileId));
    return this.present(row, domain);
  }

  async rotate(fileId: string): Promise<FileEmailAddress> {
    const domain = this.config.inboundEmail?.domain;
    if (!this.canRotate()) throw new PermissionDeniedException();
    await this.access.assertFileAccess(fileId, 'read');
    if (!domain) return OFF;
    const officeId = this.officeId();
    const row = await this.uow.run(async (tx) => {
      const rotatedAt = new Date();
      const saved = await tx.fileEmailAddress.upsert({
        where: { fileId_officeId: { fileId, officeId } },
        create: { officeId, fileId, token: newEmailToken(), rotatedAt },
        update: { token: newEmailToken(), rotatedAt },
      });
      // Never the token itself: the audit log is read by more people than the file.
      await this.audit.log(tx, {
        entityType: 'FileEmailAddress',
        entityId: saved.id,
        action: 'UPDATE',
        newValues: { fileId, rotated: true },
      });
      return saved;
    });
    return this.present(row, domain);
  }

  private async create(fileId: string) {
    try {
      return await this.prisma.db.fileEmailAddress.create({
        data: { officeId: this.officeId(), fileId, token: newEmailToken() },
      });
    } catch (error) {
      // Two first looks at once: the other one made it.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.prisma.db.fileEmailAddress.findFirstOrThrow({ where: { fileId } });
      }
      throw error;
    }
  }

  private present(
    row: { token: string; rotatedAt: Date | null },
    domain: string,
  ): FileEmailAddress {
    return {
      enabled: true,
      address: fileEmailAddress(row.token, domain),
      rotatedAt: row.rotatedAt?.toISOString() ?? null,
      canRotate: this.canRotate(),
    };
  }

  private canRotate(): boolean {
    return (this.cls.get('permissions') ?? []).includes('manage:office');
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }
}
