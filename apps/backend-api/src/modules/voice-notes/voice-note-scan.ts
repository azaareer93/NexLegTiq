import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { AuditService } from '../../common/audit/audit.service';
import { StorageService } from '../../common/storage/storage.service';
import { PrismaService } from '../../database/prisma.service';
import { UnitOfWork } from '../../database/unit-of-work';
import type { VoiceNoteJob } from '../documents/document-jobs';
import { ClamavScanner } from '../documents/upload/clamav-scanner';

export type VoiceNoteScanOutcome = 'CLEAN' | 'QUARANTINED' | 'SKIPPED';

/**
 * The malware scan of a voice note (D-291), run by the `ocr` worker in the note's office: clean → READY; infected →
 * QUARANTINED, the object deleted and a SECURITY audit row; one deleted or already decided changes nothing. A scan that
 * cannot finish throws (retried) and ends FAILED, never playable — but its audio is kept: a hearing cannot be recorded
 * twice, so the scan can be retried.
 */
@Injectable()
export class VoiceNoteScan {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uow: UnitOfWork,
    private readonly storage: StorageService,
    private readonly scanner: ClamavScanner,
    private readonly audit: AuditService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(VoiceNoteScan.name);
  }

  async run({ voiceNoteId }: VoiceNoteJob, signal: AbortSignal): Promise<VoiceNoteScanOutcome> {
    const scanning = { id: voiceNoteId, status: 'SCANNING' as const };
    const note = await this.prisma.db.voiceNote.findFirst({
      where: scanning,
      select: { storageKey: true, fileId: true },
    });
    if (!note) return 'SKIPPED';
    const result = await this.scanner.scan(await this.storage.getStream(note.storageKey), signal);
    if (!result.infected) {
      const { count } = await this.prisma.db.voiceNote.updateMany({
        where: scanning,
        data: { status: 'READY' },
      });
      return count > 0 ? 'CLEAN' : 'SKIPPED';
    }
    const quarantined = await this.uow.run(async (tx, afterCommit) => {
      const { count } = await tx.voiceNote.updateMany({
        where: scanning,
        data: { status: 'QUARANTINED' },
      });
      if (count === 0) return false;
      await this.audit.log(tx, {
        entityType: 'VoiceNote',
        entityId: voiceNoteId,
        action: 'SECURITY',
        userId: null,
        newValues: {
          event: 'MALWARE_DETECTED',
          fileId: note.fileId,
          signature: result.signature,
        },
      });
      afterCommit(() => this.storage.delete(note.storageKey), 'delete infected voice note');
      return true;
    });
    if (!quarantined) return 'SKIPPED';
    this.logger.warn({ voiceNoteId }, 'Malware found in a voice note');
    return 'QUARANTINED';
  }

  /** After the last failed attempt: not playable, its audio kept for a retry. */
  async markFailed({ voiceNoteId }: VoiceNoteJob): Promise<void> {
    await this.prisma.db.voiceNote.updateMany({
      where: { id: voiceNoteId, status: 'SCANNING' },
      data: { status: 'FAILED' },
    });
  }
}
