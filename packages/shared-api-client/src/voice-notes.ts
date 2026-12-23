import { DownloadLinkSchema, VoiceNoteSchema } from '@nexlegtiq/shared-contracts';
import type { DownloadLink, VoiceNote } from '@nexlegtiq/shared-contracts';

import type { ApiClient } from './api-client.js';

export interface VoiceNoteInput {
  readonly file: Blob;
  readonly filename: string;
  readonly isConfidential: boolean;
  /** Whole seconds as the browser measured them; null when it could not. */
  readonly durationSeconds: number | null;
}

/** Voice notes of a file (D-291). */
export function voiceNotesApi(client: ApiClient, fileId: string) {
  const base = `cases/${encodeURIComponent(fileId)}/voice-notes`;
  const path = (id: string) => `${base}/${encodeURIComponent(id)}`;
  return {
    list: (signal?: AbortSignal): Promise<VoiceNote[]> =>
      client.request({ method: 'GET', path: base, signal }, VoiceNoteSchema.array()),
    /** Multipart upload (202, SCANNING): the text fields go before the file (D-126). */
    upload: (
      input: VoiceNoteInput,
      onProgress?: (fraction: number) => void,
    ): Promise<VoiceNote> => {
      const form = new FormData();
      form.append('isConfidential', String(input.isConfidential));
      if (input.durationSeconds !== null) {
        form.append('durationSeconds', String(input.durationSeconds));
      }
      form.append('file', input.file, input.filename);
      return client.request(
        {
          method: 'POST',
          path: base,
          body: form,
          ...(onProgress && { onUploadProgress: onProgress }),
        },
        VoiceNoteSchema,
      );
    },
    /** A 15-minute link (audited); 422 BIZ-015 / STO-004 until scanned clean. */
    downloadLink: (id: string): Promise<DownloadLink> =>
      client.request({ method: 'GET', path: `${path(id)}/download` }, DownloadLinkSchema),
    /** Scans one again whose scan failed or was lost, `canRetry` (202); 422 BIZ-016 otherwise. */
    retry: (id: string): Promise<VoiceNote> =>
      client.request({ method: 'POST', path: `${path(id)}/retry` }, VoiceNoteSchema),
    remove: (id: string): Promise<void> => client.request({ method: 'DELETE', path: path(id) }),
  };
}
