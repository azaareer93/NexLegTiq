import {
  FileEmailAddressSchema,
  IngestedEmailDetailSchema,
  IngestedEmailSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  FileEmailAddress,
  IngestedEmail,
  IngestedEmailDetail,
} from '@nexlegtiq/shared-contracts';

import type { ApiClient } from './api-client.js';

/** A file's inbound address and correspondence (MVP-198/199, D-300): for everyone who reads the file. */
export function correspondenceApi(client: ApiClient, fileId: string) {
  const base = `cases/${encodeURIComponent(fileId)}`;
  return {
    /** `enabled: false` while the deployment has email intake switched off. */
    address: (signal?: AbortSignal): Promise<FileEmailAddress> =>
      client.request(
        { method: 'GET', path: `${base}/email-address`, signal },
        FileEmailAddressSchema,
      ),
    /** OM only: the old address stops at once. */
    rotateAddress: (): Promise<FileEmailAddress> =>
      client.request(
        { method: 'POST', path: `${base}/email-address/rotate` },
        FileEmailAddressSchema,
      ),
    list: (signal?: AbortSignal): Promise<IngestedEmail[]> =>
      client.request(
        { method: 'GET', path: `${base}/emails`, signal },
        IngestedEmailSchema.array(),
      ),
    get: (emailId: string, signal?: AbortSignal): Promise<IngestedEmailDetail> =>
      client.request(
        { method: 'GET', path: `${base}/emails/${encodeURIComponent(emailId)}`, signal },
        IngestedEmailDetailSchema,
      ),
  };
}

/** The office's held emails (D-300): the OM's to accept into their file or drop. */
export function emailQuarantineApi(client: ApiClient) {
  const path = (id: string) => `ingested-emails/quarantine/${encodeURIComponent(id)}`;
  return {
    list: (signal?: AbortSignal): Promise<IngestedEmail[]> =>
      client.request(
        { method: 'GET', path: 'ingested-emails/quarantine', signal },
        IngestedEmailSchema.array(),
      ),
    get: (id: string, signal?: AbortSignal): Promise<IngestedEmailDetail> =>
      client.request({ method: 'GET', path: path(id), signal }, IngestedEmailDetailSchema),
    /** 422 BIZ-037 once reviewed, BIZ-007 when its file is archived. */
    accept: (id: string): Promise<IngestedEmailDetail> =>
      client.request({ method: 'POST', path: `${path(id)}/accept` }, IngestedEmailDetailSchema),
    drop: (id: string): Promise<void> =>
      client.request({ method: 'POST', path: `${path(id)}/drop` }),
  };
}
