import type { PinoLogger } from 'nestjs-pino';

import { VoiceNoteScan } from './voice-note-scan';
import type { AuditService } from '../../common/audit/audit.service';
import type { StorageService } from '../../common/storage/storage.service';
import type { PrismaService } from '../../database/prisma.service';
import type { UnitOfWork } from '../../database/unit-of-work';
import type { ClamavScanner } from '../documents/upload/clamav-scanner';

const NOTE = { storageKey: 'o1/f1/v1/x.webm', fileId: 'f1' };
const SCANNING = { id: 'v1', status: 'SCANNING' };
const signal = new AbortController().signal;

function setup(note: object | null, infected: boolean, updated = 1) {
  const db = {
    voiceNote: {
      findFirst: jest.fn().mockResolvedValue(note),
      updateMany: jest.fn().mockResolvedValue({ count: updated }),
    },
  };
  const storage = { getStream: jest.fn().mockResolvedValue('stream'), delete: jest.fn() };
  const audit = { log: jest.fn() };
  const scanner = {
    scan: jest.fn().mockResolvedValue(infected ? { infected, signature: 'Eicar' } : { infected }),
  };
  const scan = new VoiceNoteScan(
    { db } as unknown as PrismaService,
    {
      run: async (
        work: (tx: typeof db, after: (task: () => Promise<unknown>) => void) => Promise<unknown>,
      ) => {
        const after: (() => Promise<unknown>)[] = [];
        const result = await work(db, (task) => after.push(task));
        for (const task of after) await task();
        return result;
      },
    } as unknown as UnitOfWork,
    storage as unknown as StorageService,
    scanner as unknown as ClamavScanner,
    audit as unknown as AuditService,
    { setContext: jest.fn(), warn: jest.fn() } as unknown as PinoLogger,
  );
  return { scan, db, storage, audit, scanner };
}

describe('VoiceNoteScan (D-291)', () => {
  it('should make a clean voice note playable', async () => {
    const { scan, db } = setup(NOTE, false);
    await expect(scan.run({ voiceNoteId: 'v1' }, signal)).resolves.toBe('CLEAN');
    expect(db.voiceNote.updateMany).toHaveBeenCalledWith({
      where: SCANNING,
      data: { status: 'READY' },
    });
  });

  it('should quarantine malware, audit it and delete the audio', async () => {
    const { scan, storage, audit } = setup(NOTE, true);
    await expect(scan.run({ voiceNoteId: 'v1' }, signal)).resolves.toBe('QUARANTINED');
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'SECURITY',
        entityId: 'v1',
        newValues: { event: 'MALWARE_DETECTED', fileId: 'f1', signature: 'Eicar' },
      }),
    );
    expect(storage.delete).toHaveBeenCalledWith(NOTE.storageKey);
  });

  it('should change nothing for a note deleted or decided meanwhile', async () => {
    const gone = setup(null, false);
    await expect(gone.scan.run({ voiceNoteId: 'v1' }, signal)).resolves.toBe('SKIPPED');
    expect(gone.scanner.scan).not.toHaveBeenCalled();
    await expect(setup(NOTE, false, 0).scan.run({ voiceNoteId: 'v1' }, signal)).resolves.toBe(
      'SKIPPED',
    );
    const raced = setup(NOTE, true, 0);
    await expect(raced.scan.run({ voiceNoteId: 'v1' }, signal)).resolves.toBe('SKIPPED');
    expect(raced.storage.delete).not.toHaveBeenCalled();
  });

  it('should mark a scan that never finished FAILED and keep its audio', async () => {
    const { scan, db, storage } = setup(NOTE, false);
    await scan.markFailed({ voiceNoteId: 'v1' });
    expect(db.voiceNote.updateMany).toHaveBeenCalledWith({
      where: SCANNING,
      data: { status: 'FAILED' },
    });
    expect(storage.delete).not.toHaveBeenCalled();
  });
});
