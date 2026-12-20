import { Injectable } from '@nestjs/common';
import type {
  AdminDocumentTemplateQuery,
  CreateDocumentTemplateRequest,
  DocumentTemplate,
  DocumentTemplateSummary,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';

import {
  auditValues,
  cleanBody,
  SUMMARY_SELECT,
  TEMPLATE_SELECT,
  templateWhere,
  toSummary,
  toTemplate,
} from './template-rows';
import { changes } from '../../common/audit/changes';
import type { ClientInfo } from '../../common/context/client-info';
import { ResourceNotFoundException } from '../../common/errors/app.exception';
import { PaginatedResult } from '../../common/http/paginated-result';
import { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { PlatformAuditService } from '../platform-auth/platform-audit.service';

type Tx = Prisma.TransactionClient;

/**
 * Platform templates for the platform admin (MVP-188, D-272): rows with no office, which every office reads and
 * duplicates. Offices' own templates are never reached here (an office template id → 404). Every change is audited.
 * unscoped: platform reference data, written only by the platform admin (D-080).
 */
@Injectable()
export class PlatformTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: PlatformAuditService,
  ) {}

  async list(query: AdminDocumentTemplateQuery): Promise<PaginatedResult<DocumentTemplateSummary>> {
    const where = { ...templateWhere(query), officeId: null };
    // unscoped: see the class comment.
    const db = this.prisma.unscoped();
    const [rows, total] = await Promise.all([
      db.documentTemplate.findMany({
        where,
        select: SUMMARY_SELECT,
        orderBy: [{ nameAr: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      db.documentTemplate.count({ where }),
    ]);
    return PaginatedResult.of(rows.map(toSummary), {
      page: query.page,
      limit: query.limit,
      total,
    });
  }

  async get(id: string): Promise<DocumentTemplate> {
    // unscoped: see the class comment.
    return toTemplate(await this.find(this.prisma.unscoped(), id));
  }

  async create(
    input: CreateDocumentTemplateRequest,
    adminId: string,
    client: ClientInfo,
  ): Promise<DocumentTemplate> {
    const data = { ...input, body: cleanBody(input.body) };
    return this.write(async (tx) => {
      const row = await tx.documentTemplate.create({ data, select: TEMPLATE_SELECT });
      await this.log(tx, adminId, client, 'TEMPLATE_CREATED', row.id, undefined, auditValues(data));
      return toTemplate(row);
    });
  }

  async update(
    id: string,
    input: UpdateDocumentTemplateRequest,
    adminId: string,
    client: ClientInfo,
  ): Promise<DocumentTemplate> {
    const data = input.body === undefined ? input : { ...input, body: cleanBody(input.body) };
    return this.write(async (tx) => {
      const before = await this.find(tx, id);
      const { old, next } = changes(before, data);
      if (Object.keys(next).length === 0) return toTemplate(before);
      const row = await tx.documentTemplate.update({
        where: { id },
        data: next,
        select: TEMPLATE_SELECT,
      });
      await this.log(
        tx,
        adminId,
        client,
        'TEMPLATE_UPDATED',
        id,
        auditValues(old),
        auditValues(next),
      );
      return toTemplate(row);
    });
  }

  /** Offices' copies are their own rows, so deleting the platform template leaves them. */
  async remove(id: string, adminId: string, client: ClientInfo): Promise<void> {
    await this.write(async (tx) => {
      const before = await this.find(tx, id);
      await tx.documentTemplate.delete({ where: { id } });
      await this.log(tx, adminId, client, 'TEMPLATE_DELETED', id, auditValues({ ...before }), {});
    });
  }

  private async find(db: Pick<Tx, 'documentTemplate'>, id: string) {
    const row = await db.documentTemplate.findFirst({
      where: { id, officeId: null },
      select: TEMPLATE_SELECT,
    });
    if (!row) throw new ResourceNotFoundException();
    return row;
  }

  private write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    // unscoped: see the class comment.
    return this.prisma.unscoped().$transaction(work);
  }

  private log(
    tx: Tx,
    adminId: string,
    client: ClientInfo,
    action: string,
    entityId: string,
    oldValues: Record<string, unknown> | undefined,
    newValues: Record<string, unknown>,
  ): Promise<void> {
    // Names, enums, ids, dates and a length only: through JSON, dates become strings.
    const json = (values?: Record<string, unknown>) =>
      values && (JSON.parse(JSON.stringify(values)) as Prisma.InputJsonObject);
    return this.audit.log(
      {
        adminId,
        action,
        entityType: 'DocumentTemplate',
        entityId,
        oldValues: json(oldValues),
        newValues: json(newValues),
      },
      client,
      tx,
    );
  }
}
