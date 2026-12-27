import { fileProcessApi } from '@nexlegtiq/shared-api-client';
import type {
  CompleteProcessStepRequest,
  FileProcess,
  FileProcessTracker,
  StartFileProcessRequest,
} from '@nexlegtiq/shared-contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

const process = fileProcessApi(apiClient);

/** Under the file's detail key, so the realtime bridge (D-129) refreshes it with the file. */
export const fileProcessKey = (fileId: string) => [...caseKeys.detail(fileId), 'process'] as const;

/** `GET /cases/:id/process`: the tracker (null before one is started) and the processes that fit the file (D-273). */
export const useFileProcess = (fileId: string) =>
  useQuery({
    queryKey: fileProcessKey(fileId),
    queryFn: ({ signal }) => process.get(fileId, signal),
  });

/** Start, complete and undo; the tracker is replaced in the cache, the timeline and dashboard refetch. */
export function useFileProcessMutations(fileId: string) {
  const queryClient = useQueryClient();
  const onSuccess = (tracker: FileProcessTracker) => {
    queryClient.setQueryData<FileProcess>(fileProcessKey(fileId), (current) =>
      current ? { ...current, tracker } : current,
    );
    void queryClient.invalidateQueries({ queryKey: [...caseKeys.detail(fileId), 'timeline'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
  return {
    start: useMutation({
      mutationFn: (body: StartFileProcessRequest) => process.start(fileId, body),
      onSuccess,
    }),
    complete: useMutation({
      mutationFn: (args: { stepId: string; body: CompleteProcessStepRequest }) =>
        process.complete(fileId, args.stepId, args.body),
      onSuccess,
    }),
    undo: useMutation({
      mutationFn: (stepId: string) => process.undo(fileId, stepId),
      onSuccess,
    }),
  };
}
