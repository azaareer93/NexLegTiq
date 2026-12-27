import {
  AiJobAcceptedSchema,
  EvidenceSuggestionSchema,
  FileClaimSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AiJobAccepted,
  CreateEvidenceSuggestionsRequest,
  CreateFileClaimRequest,
  DecideEvidenceSuggestionRequest,
  EvidenceSuggestion,
  FileClaim,
  UpdateFileClaimRequest,
} from '@nexlegtiq/shared-contracts';

import type { ApiClient } from './api-client.js';

const id = encodeURIComponent;

/** A file's claims and defences and their AI evidence suggestions (D-281). */
export function evidenceApi(client: ApiClient) {
  const claims = (fileId: string) => `cases/${id(fileId)}/claims`;
  const suggestions = (fileId: string) => `cases/${id(fileId)}/evidence-suggestions`;
  return {
    claims: (fileId: string, signal?: AbortSignal): Promise<FileClaim[]> =>
      client.request({ method: 'GET', path: claims(fileId), signal }, FileClaimSchema.array()),
    addClaim: (fileId: string, body: CreateFileClaimRequest): Promise<FileClaim> =>
      client.request({ method: 'POST', path: claims(fileId), body }, FileClaimSchema),
    updateClaim: (
      fileId: string,
      claimId: string,
      body: UpdateFileClaimRequest,
    ): Promise<FileClaim> =>
      client.request(
        { method: 'PATCH', path: `${claims(fileId)}/${id(claimId)}`, body },
        FileClaimSchema,
      ),
    removeClaim: (fileId: string, claimId: string): Promise<void> =>
      client.request({ method: 'DELETE', path: `${claims(fileId)}/${id(claimId)}` }),
    suggestions: (fileId: string, signal?: AbortSignal): Promise<EvidenceSuggestion[]> =>
      client.request(
        { method: 'GET', path: suggestions(fileId), signal },
        EvidenceSuggestionSchema.array(),
      ),
    /** Queues a run over the file's claims: follow the job (`GET /jobs/:id`, `ai.job.*`). */
    suggest: (fileId: string, body: CreateEvidenceSuggestionsRequest): Promise<AiJobAccepted> =>
      client.request({ method: 'POST', path: suggestions(fileId), body }, AiJobAcceptedSchema),
    decide: (
      fileId: string,
      suggestionId: string,
      body: DecideEvidenceSuggestionRequest,
    ): Promise<EvidenceSuggestion> =>
      client.request(
        { method: 'PATCH', path: `${suggestions(fileId)}/${id(suggestionId)}`, body },
        EvidenceSuggestionSchema,
      ),
  };
}
