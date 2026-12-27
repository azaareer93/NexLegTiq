import {
  CourtProcessSchema,
  FileProcessSchema,
  FileProcessTrackerSchema,
} from '@nexlegtiq/shared-contracts';
import type {
  AdminCourtProcessQuerySchema,
  CompleteProcessStepRequest,
  CourtProcess,
  CourtProcessQuerySchema,
  CreateCourtProcessRequest,
  FileProcess,
  FileProcessTracker,
  StartFileProcessRequest,
  UpdateCourtProcessRequest,
} from '@nexlegtiq/shared-contracts';
import { z } from 'zod';

import type { ApiClient } from './api-client.js';

type Params<S extends z.ZodType> = Partial<Record<keyof z.input<S>, string>>;
export type CourtProcessListParams = Params<typeof CourtProcessQuerySchema>;
export type AdminCourtProcessListParams = Params<typeof AdminCourtProcessQuerySchema>;

const ListSchema = z.array(CourtProcessSchema);
const id = encodeURIComponent;

/** The office's court process library (D-273): platform processes of its country plus its own copies. */
export function courtProcessesApi(client: ApiClient) {
  const one = (processId: string) => `court-processes/${id(processId)}`;
  return {
    list: (query: CourtProcessListParams, signal?: AbortSignal): Promise<CourtProcess[]> =>
      client.request({ method: 'GET', path: 'court-processes', query, signal }, ListSchema),
    copy: (processId: string): Promise<CourtProcess> =>
      client.request({ method: 'POST', path: `${one(processId)}/copy` }, CourtProcessSchema),
    update: (processId: string, body: UpdateCourtProcessRequest): Promise<CourtProcess> =>
      client.request({ method: 'PATCH', path: one(processId), body }, CourtProcessSchema),
    remove: (processId: string): Promise<void> =>
      client.request({ method: 'DELETE', path: one(processId) }),
  };
}

/** The court process tracked on a file (D-273). */
export function fileProcessApi(client: ApiClient) {
  const base = (fileId: string) => `cases/${id(fileId)}/process`;
  const step = (fileId: string, stepId: string) => `${base(fileId)}/steps/${id(stepId)}/complete`;
  return {
    get: (fileId: string, signal?: AbortSignal): Promise<FileProcess> =>
      client.request({ method: 'GET', path: base(fileId), signal }, FileProcessSchema),
    start: (fileId: string, body: StartFileProcessRequest): Promise<FileProcessTracker> =>
      client.request({ method: 'PUT', path: base(fileId), body }, FileProcessTrackerSchema),
    complete: (
      fileId: string,
      stepId: string,
      body: CompleteProcessStepRequest,
    ): Promise<FileProcessTracker> =>
      client.request(
        { method: 'POST', path: step(fileId, stepId), body },
        FileProcessTrackerSchema,
      ),
    undo: (fileId: string, stepId: string): Promise<FileProcessTracker> =>
      client.request({ method: 'DELETE', path: step(fileId, stepId) }, FileProcessTrackerSchema),
  };
}

/** Platform admin: court processes per country (D-273; no delete — deactivate). */
export function adminCourtProcessesApi(client: ApiClient) {
  return {
    list: (query: AdminCourtProcessListParams, signal?: AbortSignal): Promise<CourtProcess[]> =>
      client.request({ method: 'GET', path: 'admin/court-processes', query, signal }, ListSchema),
    create: (body: CreateCourtProcessRequest): Promise<CourtProcess> =>
      client.request({ method: 'POST', path: 'admin/court-processes', body }, CourtProcessSchema),
    update: (processId: string, body: UpdateCourtProcessRequest): Promise<CourtProcess> =>
      client.request(
        { method: 'PATCH', path: `admin/court-processes/${id(processId)}`, body },
        CourtProcessSchema,
      ),
  };
}
