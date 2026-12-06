import { adminCourtProcessesApi } from '@nexlegtiq/shared-api-client';
import type {
  CreateCourtProcessRequest,
  UpdateCourtProcessRequest,
} from '@nexlegtiq/shared-contracts';
import type { Jurisdiction } from '@nexlegtiq/shared-types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../auth/session';

const processes = adminCourtProcessesApi(apiClient);

export const processKeys = {
  all: ['admin-court-processes'] as const,
  list: (jurisdiction: Jurisdiction) => [...processKeys.all, jurisdiction] as const,
};

export const useProcessesList = (jurisdiction: Jurisdiction) =>
  useQuery({
    queryKey: processKeys.list(jurisdiction),
    queryFn: ({ signal }) => processes.list({ jurisdiction }, signal),
  });

/** Create or edit a platform process; the lists refetch afterwards. */
export function useProcessMutations() {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: processKeys.all });
  return {
    create: useMutation({
      mutationFn: (body: CreateCourtProcessRequest) => processes.create(body),
      onSuccess,
    }),
    update: useMutation({
      mutationFn: (args: { id: string; body: UpdateCourtProcessRequest }) =>
        processes.update(args.id, args.body),
      onSuccess,
    }),
  };
}
