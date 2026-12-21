import { generatedDocumentsApi } from '@nexlegtiq/shared-api-client';
import type { GeneratedDocument, MergeOverrides } from '@nexlegtiq/shared-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormInstance } from 'antd';
import { useEffect, useRef } from 'react';

import { documentKeys } from './use-documents';
import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

export const generated = generatedDocumentsApi(apiClient);

/** Whether the job still runs, or the error code it failed with (a stuck or unreadable job fails as SYS-001). */
export function outcome(
  starting: boolean,
  job: Pick<GeneratedDocument, 'status' | 'errorCode'> | undefined,
  stuck: boolean,
): { running: boolean; failed: string | null } {
  if (job?.status === 'FAILED') return { running: false, failed: job.errorCode ?? 'SYS-001' };
  if (job?.status === 'QUEUED' && stuck) return { running: false, failed: 'SYS-001' };
  return { running: starting || job?.status === 'QUEUED', failed: null };
}

/** Milliseconds between checks of a queued generation (D-283: a job on the report queue). */
export const GENERATION_POLL_MS = 2000;
/** How long a job may stay queued before the dialog gives up on it (the worker retries once; a stuck job must not lock it). */
export const GENERATION_TIMEOUT_MS = 5 * 60_000;

export type Format = 'PDF' | 'DOCX';

/**
 * The preview page: the filled body (sanitized by the API, values escaped, D-272/D-283) in a sandboxed frame that runs
 * nothing, in the template's direction, with each missing field's blank line highlighted.
 */
export function previewDocument(html: string, language: 'AR' | 'EN'): string {
  const lang = language === 'AR' ? 'ar' : 'en';
  const dir = language === 'AR' ? 'rtl' : 'ltr';
  return `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{font-family:'IBM Plex Sans Arabic',Tahoma,'Noto Naskh Arabic',system-ui,sans-serif;line-height:1.8;margin:16px}.nlq-missing{background:#fff1b8;outline:2px dashed #d48806}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px}</style></head><body>${html}</body></html>`;
}

/** The typed overrides, trimmed, without the empty ones. */
export const typedOverrides = (form: FormInstance): MergeOverrides =>
  Object.fromEntries(
    Object.entries(form.getFieldsValue(true) as Record<string, string | undefined>)
      .map(([field, value]) => [field, value?.trim() ?? ''] as const)
      .filter(([, value]) => value !== ''),
  );

/** The job: queue it, then poll it until READY or FAILED; READY refreshes the file's documents and calls `onReady` once. */
export function useGeneration(fileId: string, onReady: () => void) {
  const queryClient = useQueryClient();
  const start = useMutation({
    mutationFn: (body: { templateId: string; overrides: MergeOverrides; format: Format }) =>
      generated.generate(fileId, body),
  });
  const expired = (at: number) =>
    start.submittedAt > 0 && at - start.submittedAt > GENERATION_TIMEOUT_MS;
  const job = useQuery({
    queryKey: ['generated-documents', fileId, 'job', start.data?.id],
    queryFn: ({ signal }) => generated.get(fileId, start.data?.id ?? '', signal),
    enabled: start.data !== undefined,
    // Stops on READY/FAILED, on an error reading the job, and after GENERATION_TIMEOUT_MS.
    refetchInterval: (state) =>
      state.state.status !== 'error' &&
      !expired(state.state.dataUpdatedAt) &&
      (state.state.data ?? start.data)?.status === 'QUEUED'
        ? GENERATION_POLL_MS
        : false,
  });
  const { running, failed } = outcome(
    start.isPending,
    job.data ?? start.data,
    job.isError || expired(job.dataUpdatedAt),
  );
  const ready = job.data?.status === 'READY';
  const announced = useRef(false);
  useEffect(() => {
    if (!ready || announced.current) return;
    announced.current = true;
    void queryClient.invalidateQueries({ queryKey: documentKeys.file(fileId) });
    void queryClient.invalidateQueries({ queryKey: caseKeys.detail(fileId) });
    onReady();
  }, [ready, fileId, queryClient, onReady]);
  /** A job left before it ended still lands in the file: its list refreshes when the dialog closes. */
  const abandon = () => {
    if (start.data) void queryClient.invalidateQueries({ queryKey: documentKeys.file(fileId) });
  };
  return {
    start,
    abandon,
    running,
    failed,
  };
}
