import { adminTemplatesApi } from '@nexlegtiq/shared-api-client';
import type { AdminTemplateListParams } from '@nexlegtiq/shared-api-client';
import type {
  CreateDocumentTemplateRequest,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../auth/session';

const templates = adminTemplatesApi(apiClient);

export const templateKeys = {
  all: ['admin-templates'] as const,
  list: (query: AdminTemplateListParams) => [...templateKeys.all, 'list', query] as const,
  one: (id: string) => [...templateKeys.all, 'one', id] as const,
};

export const useTemplatesList = (query: AdminTemplateListParams) =>
  useQuery({
    queryKey: templateKeys.list(query),
    queryFn: ({ signal }) => templates.list(query, signal),
    placeholderData: keepPreviousData,
  });

/** A platform template with its body; `null` = nothing to load. */
export const useTemplate = (id: string | null) =>
  useQuery({
    queryKey: templateKeys.one(id ?? ''),
    queryFn: ({ signal }) => templates.get(id ?? '', signal),
    enabled: id !== null,
  });

/** Create, edit or delete a platform template (audited on the platform, D-272); the lists refetch afterwards. */
export function useTemplateMutations() {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: templateKeys.all });
  return {
    create: useMutation({
      mutationFn: (body: CreateDocumentTemplateRequest) => templates.create(body),
      onSuccess,
    }),
    update: useMutation({
      mutationFn: (args: { id: string; body: UpdateDocumentTemplateRequest }) =>
        templates.update(args.id, args.body),
      onSuccess,
    }),
    remove: useMutation({ mutationFn: (id: string) => templates.remove(id), onSuccess }),
  };
}
