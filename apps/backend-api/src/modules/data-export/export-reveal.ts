import { CipherContexts } from '../../common/crypto/cipher-contexts';
import type { FieldCipher } from '../../common/crypto/field-cipher';

/** A value an export could not decrypt: named by table, row and column, never by its content (D-296). */
export interface UnreadableValue {
  readonly entity: string;
  readonly id: string;
  readonly field: string;
}

type Row = Readonly<Record<string, unknown>>;

/** The prefix every encrypted value carries (`v<key version>:`, D-056). */
const ENCRYPTED = /^v\d+:/;

/**
 * Turns an office's encrypted columns back into the text its people typed, for an export (D-296). Values are encrypted
 * at rest only (D-056): an export is the office's own copy, so it carries what the app shows, not ciphertext that no one
 * outside the platform can read. Each value is decrypted with the context its writer bound it to (`CipherContexts`), so
 * a value that is not this office's row fails instead of being read. A value that fails (wrong context, unknown key,
 * tampered) becomes null and is listed in `unreadable`: one damaged value never costs the office the rest of its copy.
 */
export class ExportReveal {
  readonly unreadable: UnreadableValue[] = [];

  constructor(
    private readonly cipher: FieldCipher,
    private readonly officeId: string,
  ) {}

  /** Clients' national and tax ids. */
  clients(rows: readonly Row[]): Row[] {
    return rows.map((row) => {
      const id = String(row['id']);
      const ctx = (field: 'nationalId' | 'taxId') =>
        CipherContexts.client(field, this.officeId, id);
      return {
        ...row,
        nationalId: this.id('clients', id, 'nationalId', row['nationalId'], ctx('nationalId')),
        taxId: this.id('clients', id, 'taxId', row['taxId'], ctx('taxId')),
      };
    });
  }

  /** The party registry's national and tax ids and notes. */
  parties(rows: readonly Row[]): Row[] {
    return rows.map((row) => {
      const id = String(row['id']);
      const ctx = (field: 'nationalId' | 'taxId' | 'notes') =>
        CipherContexts.party(field, this.officeId, id);
      return {
        ...row,
        nationalId: this.id('parties', id, 'nationalId', row['nationalId'], ctx('nationalId')),
        taxId: this.id('parties', id, 'taxId', row['taxId'], ctx('taxId')),
        notes: this.id('parties', id, 'notes', row['notes'], ctx('notes')),
      };
    });
  }

  /** Confidential notes' bodies (other notes are stored as written). */
  notes(rows: readonly Row[], entity = 'notes'): Row[] {
    return rows.map((row) => {
      if (row['isConfidential'] !== true) return row;
      const id = String(row['id']);
      return {
        ...row,
        body: this.open(entity, id, 'body', row['body'], CipherContexts.note(this.officeId, id)),
      };
    });
  }

  /** Portal messages' bodies, every one encrypted (D-280). */
  portalMessages(rows: readonly Row[]): Row[] {
    return rows.map((row) => {
      const id = String(row['id']);
      const context = CipherContexts.portalMessage(this.officeId, String(row['threadId']), id);
      return { ...row, body: this.open('portalMessages', id, 'body', row['body'], context) };
    });
  }

  /**
   * An identifier column: an organisation's tax id written before encryption may still be plaintext until the rotation
   * command reseals it (D-270), so only a prefixed value is decrypted.
   */
  private id(entity: string, id: string, field: string, value: unknown, context: string): unknown {
    return typeof value === 'string' && ENCRYPTED.test(value)
      ? this.open(entity, id, field, value, context)
      : (value ?? null);
  }

  private open(
    entity: string,
    id: string,
    field: string,
    value: unknown,
    context: string,
  ): string | null {
    if (value === null || value === undefined || value === '') return null;
    try {
      return this.cipher.decrypt(String(value), context);
    } catch {
      this.unreadable.push({ entity, id, field });
      return null;
    }
  }
}
