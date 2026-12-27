import { Injectable } from '@nestjs/common';
import type {
  CreateDocumentTemplateRequest,
  DocumentTemplate,
  DocumentTemplateQuery,
  DocumentTemplateSummary,
  DuplicateDocumentTemplateRequest,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';
import { ClsService } from 'nestjs-cls';

import {
  auditValues,
  cleanBody,
  SUMMARY_SELECT,
  TEMPLATE_SELECT,
  templateWhere,
  toSummary,
  toTemplate,
} from './template-rows';
import { AuditService } from '../../common/audit/audit.service';
import { changes } from '../../common/audit/changes';
import type { RequestContext } from '../../common/context/request-context';
import {
  PermissionDeniedException,
  ResourceNotFoundException,
} from '../../common/errors/app.exception';
import { PaginatedResult } from '../../common/http/paginated-result';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { ScopedTransaction } from '../../database/unit-of-work';
import type { Prisma } from '../../generated/prisma/client';

/**
 * Document templates of an office (MVP-188, D-037, D-272). The tenant extension shows the platform templates and the
 * office's own (another office's → 404 RES-001) and writes only the office's own; a platform template is read-only
 * (403 AUTH-100) and is duplicated to change it. Every write is audited.
 */
@Injectable()
export class DocumentTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly audit: AuditService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async list(query: DocumentTemplateQuery): Promise<PaginatedResult<DocumentTemplateSummary>> {
    const where: Prisma.DocumentTemplateWhereInput = {
      ...templateWhere(query),
      ...(query.source === 'PLATFORM' && { officeId: null }),
      ...(query.source === 'OFFICE' && { officeId: this.officeId() }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.documentTemplate.findMany({
        where,
        select: SUMMARY_SELECT,
        orderBy: [{ nameAr: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.db.documentTemplate.count({ where }),
    ]);
    return PaginatedResult.of(rows.map(toSummary), {
      page: query.page,
      limit: query.limit,
      total,
    });
  }

  async get(id: string): Promise<DocumentTemplate> {
    return toTemplate(await this.find(id));
  }

  async create(input: CreateDocumentTemplateRequest): Promise<DocumentTemplate> {
    const data = { ...input, body: cleanBody(input.body) };
    return this.uow.run(async (tx) => {
      const row = await tx.documentTemplate.create({
        data: { ...data, officeId: this.officeId() },
        select: TEMPLATE_SELECT,
      });
      await this.log(tx, row.id, 'CREATE', null, auditValues(data));
      return toTemplate(row);
    });
  }

  /** A copy of a visible template (platform or the office's own) as a new template of the office. */
  async duplicate(id: string, input: DuplicateDocumentTemplateRequest): Promise<DocumentTemplate> {
    return this.uow.run(async (tx) => {
      const source = await this.find(id, tx);
      const data = {
        nameAr: input.nameAr ?? source.nameAr,
        nameEn: source.nameEn,
        category: source.category,
        language: source.language,
        country: source.country,
        body: source.body,
      };
      const row = await tx.documentTemplate.create({
        data: { ...data, officeId: this.officeId() },
        select: TEMPLATE_SELECT,
      });
      await this.log(tx, row.id, 'CREATE', null, { ...auditValues(data), duplicatedFrom: id });
      return toTemplate(row);
    });
  }

  async update(id: string, input: UpdateDocumentTemplateRequest): Promise<DocumentTemplate> {
    const data = input.body === undefined ? input : { ...input, body: cleanBody(input.body) };
    return this.uow.run(async (tx) => {
      const before = await this.findOwn(id, tx);
      const { old, next } = changes(before, data);
      if (Object.keys(next).length === 0) return toTemplate(before);
      await tx.documentTemplate.updateMany({ where: { id }, data: next });
      await this.log(tx, id, 'UPDATE', auditValues(old), auditValues(next));
      return toTemplate(await this.find(id, tx));
    });
  }

  async remove(id: string): Promise<void> {
    await this.uow.run(async (tx) => {
      const before = await this.findOwn(id, tx);
      const { count } = await tx.documentTemplate.deleteMany({ where: { id } });
      if (count === 0) throw new ResourceNotFoundException();
      await this.log(tx, id, 'DELETE', auditValues({ ...before }), null);
    });
  }

  private async find(id: string, db: Pick<ScopedTransaction, 'documentTemplate'> = this.prisma.db) {
    const row = await db.documentTemplate.findFirst({ where: { id }, select: TEMPLATE_SELECT });
    if (!row) throw new ResourceNotFoundException();
    return row;
  }

  /** The office's own template; a platform one → 403 AUTH-100 (duplicate it instead). */
  private async findOwn(id: string, tx: ScopedTransaction) {
    const row = await this.find(id, tx);
    if (row.officeId === null) throw new PermissionDeniedException();
    return row;
  }

  private officeId(): string {
    // Guarded routes always set it; its absence is a wiring error (500).
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the request context');
    return officeId;
  }

  private log(
    tx: ScopedTransaction,
    entityId: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE',
    oldValues: Record<string, unknown> | null,
    newValues: Record<string, unknown> | null,
  ): Promise<void> {
    return this.audit.log(tx, {
      entityType: 'DocumentTemplate',
      entityId,
      action,
      oldValues,
      newValues,
    });
  }
}
