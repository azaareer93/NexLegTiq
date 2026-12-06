/**
 * The additional data each encrypted column is bound to (D-056, D-108): column, office and row, so a ciphertext copied
 * elsewhere fails to decrypt. One place for every writer, reader and the key rotation (D-270) — a context that drifts
 * between them makes values unreadable.
 */
export const CipherContexts = {
  client(field: 'nationalId' | 'taxId', officeId: string, clientId: string): string {
    return `clients.${COLUMNS[field]}:${officeId}:${clientId}`;
  },
  party(field: 'nationalId' | 'taxId' | 'notes', officeId: string, partyId: string): string {
    return `parties.${COLUMNS[field]}:${officeId}:${partyId}`;
  },
  note(officeId: string, noteId: string): string {
    return `file_notes.body:${officeId}:${noteId}`;
  },
  /** A portal message (D-280): bound to its thread too, so a body moved to another conversation fails to decrypt. */
  portalMessage(officeId: string, threadId: string, messageId: string): string {
    return `portal_messages.body:${officeId}:${threadId}:${messageId}`;
  },
  userMfaSecret(userId: string): string {
    return `users.mfa_secret:${userId}`;
  },
  adminMfaSecret(adminId: string): string {
    return `platform_admins.mfa_secret:${adminId}`;
  },
} as const;

const COLUMNS = { nationalId: 'national_id', taxId: 'tax_id', notes: 'notes' } as const;
