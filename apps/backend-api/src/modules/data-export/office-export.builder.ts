import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';

import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { PinoLogger } from 'nestjs-pino';
import { ZipFile } from 'yazl';
import { z } from 'zod';

import { csvTable } from './export-csv';
import { EXPORT_DATASETS } from './export-datasets';
import type { Dataset, Rows } from './export-datasets';
import { ExportReveal } from './export-reveal';
import type { UnreadableValue } from './export-reveal';
import { addVoiceNotes, segment } from './export-zip';
import type { ManifestEntry } from './export-zip';
import type { RequestContext } from '../../common/context/request-context';
import { FieldCipher } from '../../common/crypto/field-cipher';
import { MailService } from '../../common/mail/mail.service';
import { StorageService } from '../../common/storage/storage.service';
import { AppConfig } from '../../config/app-config';
import { PrismaService } from '../../database/prisma.service';

export const OFFICE_EXPORT_JOB = 'office-export';
export const OfficeExportJobSchema = z.object({ exportId: z.uuid() });
export type OfficeExportJob = z.infer<typeof OfficeExportJobSchema>;

/** How long a finished export stays downloadable (D-184). */
export const EXPORT_DAYS = 7;
const DAY_MS = 86_400_000;

/** JSON with BigInt as text (Decimal and Date already serialise as text). */
const json = (value: unknown) =>
  Buffer.from(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2),
  );
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
/**
 * Builds an office's export (MVP-106, D-184, D-296) in the report worker, in the office's tenant context: one JSON file
 * per dataset (`EXPORT_DATASETS`, encrypted columns decrypted), CSVs of files, clients, invoices and time entries, every live document under `documents/<file>/<folders>/`,
 * every scanned voice note under `voice-notes/<file>/` (D-291), and `manifest.json` with the SHA-256 of each entry.
 * The ZIP streams to storage (encrypted at rest when configured), then the requester gets an email that links to the app.
 * shortcut: each entity's JSON is built in memory (fine for an office's tables; page it if an office outgrows that).
 */
@Injectable()
export class OfficeExportBuilder {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly config: AppConfig,
    private readonly cls: ClsService<RequestContext>,
    private readonly logger: PinoLogger,
    private readonly cipher: FieldCipher,
  ) {
    this.logger.setContext(OfficeExportBuilder.name);
  }

  async run({ exportId }: OfficeExportJob): Promise<Record<string, unknown>> {
    const db = this.prisma.db;
    const row = await db.officeExport.findFirst({ where: { id: exportId } });
    if (!row || row.status === 'READY') return { skipped: 1 };
    await db.officeExport.update({ where: { id: exportId }, data: { status: 'RUNNING' } });
    try {
      const { key, bytes, checksum } = await this.build(exportId);
      const done = await db.officeExport.update({
        where: { id: exportId },
        data: {
          status: 'READY',
          storageKey: key,
          sizeBytes: BigInt(bytes),
          checksum,
          completedAt: new Date(),
          expiresAt: new Date(Date.now() + EXPORT_DAYS * DAY_MS),
        },
        select: { requestedBy: { select: { fullName: true, email: true, uiLanguage: true } } },
      });
      await this.notify(done.requestedBy, exportId);
      return { exportId, bytes };
    } catch (error) {
      await db.officeExport.update({
        where: { id: exportId },
        data: { status: 'FAILED', errorCode: 'SYS-001' },
      });
      throw error;
    }
  }

  private async build(exportId: string) {
    const zip = new ZipFile();
    const manifest: ManifestEntry[] = [];
    const add = (path: string, data: Buffer, rows?: number) => {
      zip.addBuffer(data, path);
      manifest.push({
        path,
        sha256: sha256(data),
        bytes: data.length,
        ...(rows === undefined ? {} : { rows }),
      });
    };
    const { tables: data, unreadable } = await this.datasets();
    if (unreadable.length > 0) {
      // Counts only: never a value, and the manifest names the rows for the office.
      this.logger.warn(
        { exportId, unreadable: unreadable.length },
        'Export left values it could not decrypt',
      );
    }
    for (const [name, table] of Object.entries(data))
      add(`data/${name}.json`, json(table), table.length);
    for (const [name, csv] of Object.entries(this.csvs(data))) add(`csv/${name}.csv`, csv);
    await this.documents(zip, manifest);
    await addVoiceNotes(zip, manifest, this.prisma.db, this.storage);
    add(
      'manifest.json',
      json({
        format: 'nexlegtiq-export/2',
        officeId: this.officeId(),
        createdAt: new Date(),
        entries: manifest,
        unreadable,
      }),
    );
    zip.end();

    const key = this.storage.keyFor('exports', `${exportId}.zip`);
    const hash = createHash('sha256');
    let bytes = 0;
    const out = new PassThrough();
    out.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      bytes += chunk.length;
    });
    zip.outputStream.pipe(out);
    await this.storage.put(key, out, { contentType: 'application/zip' });
    return { key, bytes, checksum: hash.digest('hex') };
  }

  /**
   * Every dataset of the office (`EXPORT_DATASETS`), its encrypted columns decrypted (D-296), and the values that could
   * not be.
   */
  async datasets(): Promise<{ tables: Record<string, Rows>; unreadable: UnreadableValue[] }> {
    const db = this.prisma.db;
    const officeId = this.officeId();
    const datasets: [string, Dataset][] = Object.entries(EXPORT_DATASETS);
    const loaded = await Promise.all(datasets.map(([, dataset]) => dataset.load(db, officeId)));
    const tables: Record<string, Rows> = Object.fromEntries(
      datasets.map(([name], i) => [name, loaded[i] ?? []]),
    );
    const reveal = new ExportReveal(this.cipher, officeId);
    tables['clients'] = reveal.clients(tables['clients'] ?? []);
    tables['parties'] = reveal.parties(tables['parties'] ?? []);
    tables['notes'] = reveal.notes(tables['notes'] ?? []);
    tables['portalMessages'] = reveal.portalMessages(tables['portalMessages'] ?? []);
    return { tables, unreadable: reveal.unreadable };
  }

  private csvs(data: Record<string, Rows>): Record<string, Buffer> {
    const pick = (name: string, columns: readonly string[]) =>
      Buffer.from(csvTable(columns, data[name] ?? []), 'utf8');
    return {
      files: pick('files', [
        'fileNumber',
        'title',
        'fileType',
        'status',
        'priority',
        'openingDate',
        'closingDate',
      ]),
      clients: pick('clients', ['displayName', 'clientType', 'email', 'phone', 'createdAt']),
      invoices: pick('invoices', [
        'invoiceNumber',
        'status',
        'currency',
        'subtotal',
        'taxAmount',
        'total',
        'issueDate',
        'dueDate',
        'paidAt',
      ]),
      timeEntries: pick('timeEntries', [
        'workDate',
        'durationHours',
        'description',
        'isBillable',
        'hourlyRate',
        'amount',
        'currency',
      ]),
    };
  }

  /** Live, scanned documents under `documents/<file number>/<folders…>/<name>`, checksummed from their upload. */
  private async documents(zip: ZipFile, manifest: ManifestEntry[]): Promise<void> {
    const db = this.prisma.db;
    const [docs, folders, files] = await Promise.all([
      db.document.findMany({
        where: { deletedAt: null, status: 'READY' },
        select: {
          id: true,
          fileId: true,
          folderId: true,
          originalFilename: true,
          storageKey: true,
          checksumSha256: true,
          sizeBytes: true,
        },
      }),
      db.documentFolder.findMany({
        select: { id: true, parentId: true, name: true, systemKey: true },
      }),
      db.legalFile.findMany({ select: { id: true, fileNumber: true } }),
    ]);
    const byId = new Map(folders.map((f) => [f.id, f]));
    const folderPath = (id: string | null): string[] => {
      const out: string[] = [];
      for (
        let f = id ? byId.get(id) : undefined;
        f && out.length < 10;
        f = f.parentId ? byId.get(f.parentId) : undefined
      ) {
        out.unshift(segment(f.name ?? f.systemKey ?? 'folder'));
      }
      return out;
    };
    const fileNumbers = new Map(files.map((f) => [f.id, segment(f.fileNumber)]));
    for (const d of docs) {
      const path = [
        'documents',
        fileNumbers.get(d.fileId) ?? d.fileId,
        ...folderPath(d.folderId),
        `${d.id.slice(0, 8)}-${segment(d.originalFilename)}`,
      ].join('/');
      zip.addReadStreamLazy(path, (callback) => {
        this.storage.getStream(d.storageKey).then(
          (stream) => callback(null, stream),
          (error: unknown) => callback(error as Error, undefined as never),
        );
      });
      manifest.push({ path, sha256: d.checksumSha256, bytes: Number(d.sizeBytes) });
    }
  }

  private async notify(
    to: { fullName: string; email: string; uiLanguage: 'AR' | 'EN' },
    exportId: string,
  ): Promise<void> {
    const office = await this.prisma.db.office.findFirst({
      where: { id: this.officeId() },
      select: { name: true },
    });
    await this.mail
      .send(to.email, 'export-ready', to.uiLanguage, {
        name: to.fullName,
        officeName: office?.name ?? 'NexLegTiq',
        link: `${this.config.mail.officeAppUrl}/settings?export=${exportId}`,
        days: EXPORT_DAYS,
      })
      // The export is ready either way: Settings lists it.
      .catch((error: unknown) =>
        this.logger.warn({ err: error, exportId }, 'Export email not queued'),
      );
  }

  private officeId(): string {
    const officeId = this.cls.get('officeId');
    if (!officeId) throw new Error('No office in the context of an export');
    return officeId;
  }
}
