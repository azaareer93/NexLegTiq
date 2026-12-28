import { Injectable } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { AppException } from '../../common/errors/app.exception';
import { uuidV7 } from '../../common/ids/uuid-v7';
import { QueueProducer } from '../../common/queue/queue-producer';
import { QUEUE } from '../../common/queue/queues';
import { StorageService } from '../../common/storage/storage.service';
import type { AfterCommit, ScopedTransaction } from '../../database/unit-of-work';
import { documentJobId, SCAN_DOCUMENT_JOB } from '../documents/document-jobs';
import { UploadIntake } from '../documents/upload/upload-intake';
import { TimelineService } from '../timeline/timeline.service';

export interface ImportTarget {
  readonly emailId: string;
  readonly officeId: string;
  readonly fileId: string;
  readonly fromAddress: string;
  readonly subject: string;
  /** Who the documents are recorded as uploaded by: the sending office user, or the OM who accepted the email. */
  readonly uploaderId: string;
}

/**
 * Puts an accepted email into its file (D-300), inside the caller's transaction: every STORED attachment becomes a
 * document in the file's Correspondence folder (type CORRESPONDENCE), scanned like any upload before anyone may open it
 * (D-126); one that no longer fits the plan's storage is skipped (AUTH-103) and its object deleted. Then one
 * EMAIL_RECEIVED timeline event, which every reader of the file sees.
 */
@Injectable()
export class EmailImporter {
  constructor(
    private readonly intake: UploadIntake,
    private readonly storage: StorageService,
    private readonly queues: QueueProducer,
    private readonly audit: AuditService,
    private readonly timeline: TimelineService,
  ) {}

  async import(
    tx: ScopedTransaction,
    afterCommit: AfterCommit,
    target: ImportTarget,
  ): Promise<number> {
    const { emailId, officeId, fileId, uploaderId } = target;
    const attachments = await tx.ingestedEmailAttachment.findMany({
      where: { emailId, status: 'STORED' },
      // In the message's order: ids are time-ordered as they were staged.
      orderBy: { id: 'asc' },
    });
    const folder = await tx.documentFolder.findFirst({
      where: { fileId, systemKey: 'CORRESPONDENCE' },
      select: { id: true },
    });
    let imported = 0;
    for (const attachment of attachments) {
      const { storageKey, mimeType, checksumSha256 } = attachment;
      if (!storageKey || !mimeType || !checksumSha256) continue;
      if (!(await this.fits(attachment.sizeBytes))) {
        await tx.ingestedEmailAttachment.update({
          where: { id: attachment.id },
          data: { status: 'SKIPPED', skipReason: 'AUTH-103', storageKey: null },
        });
        afterCommit(
          () => this.storage.delete(storageKey),
          `delete attachment ${attachment.id} over the quota`,
        );
        continue;
      }
      const documentId = uuidV7();
      const stored = {
        originalFilename: attachment.originalFilename,
        mimeType,
        sizeBytes: attachment.sizeBytes,
        checksumSha256,
        storageKey,
      };
      await tx.document.create({
        data: {
          id: documentId,
          officeId,
          fileId,
          folderId: folder?.id ?? null,
          name: attachment.originalFilename,
          documentType: 'CORRESPONDENCE',
          status: 'SCANNING',
          uploadedById: uploaderId,
          ...stored,
        },
      });
      await tx.documentVersion.create({
        data: { officeId, documentId, versionNumber: 1, createdById: uploaderId, ...stored },
      });
      await tx.ingestedEmailAttachment.update({
        where: { id: attachment.id },
        data: { status: 'IMPORTED', documentId },
      });
      await this.audit.log(tx, {
        entityType: 'Document',
        entityId: documentId,
        action: 'CREATE',
        userId: uploaderId,
        newValues: {
          fileId,
          folderId: folder?.id ?? null,
          name: attachment.originalFilename,
          documentType: 'CORRESPONDENCE',
          mimeType,
          sizeBytes: Number(attachment.sizeBytes),
          checksumSha256,
          ingestedEmailId: emailId,
        },
      });
      const job = { documentId, versionNumber: 1 };
      afterCommit(
        () =>
          this.queues.enqueue(QUEUE.OCR, SCAN_DOCUMENT_JOB, job, {
            jobId: documentJobId('scan', job),
          }),
        `enqueue the scan of email attachment ${attachment.id}`,
      );
      imported += 1;
    }
    await this.timeline.record(tx, {
      fileId,
      eventType: 'EMAIL_RECEIVED',
      sourceType: 'IngestedEmail',
      sourceId: emailId,
      actorId: uploaderId,
      payload: { from: target.fromAddress, subject: target.subject, attachments: imported },
    });
    return imported;
  }

  /** Best effort: a staged object whose email was dropped (a leftover only costs storage). */
  async discard(key: string): Promise<void> {
    await this.storage.delete(key).catch(() => undefined);
  }

  private async fits(bytes: bigint): Promise<boolean> {
    try {
      await this.intake.assertRoomFor(bytes);
      return true;
    } catch (error) {
      if (error instanceof AppException && error.code === 'AUTH-103') return false;
      throw error;
    }
  }
}
