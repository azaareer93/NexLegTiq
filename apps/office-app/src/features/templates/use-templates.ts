import { templatesApi } from '@nexlegtiq/shared-api-client';
import type { TemplateListParams } from '@nexlegtiq/shared-api-client';
import type {
  CreateDocumentTemplateRequest,
  UpdateDocumentTemplateRequest,
} from '@nexlegtiq/shared-contracts';
import { useLanguage } from '@nexlegtiq/shared-ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../auth';

export const templates = templatesApi(apiClient);

export const templateKeys = {
  all: ['templates'] as const,
  list: (query: TemplateListParams) => [...templateKeys.all, 'list', query] as const,
  one: (id: string) => [...templateKeys.all, 'one', id] as const,
};

export const useTemplates = (query: TemplateListParams) =>
  useQuery({
    queryKey: templateKeys.list(query),
    queryFn: ({ signal }) => templates.list(query, signal),
    placeholderData: keepPreviousData,
  });

/** A template with its body (the list has none); `null` = nothing to load. */
export const useTemplate = (id: string | null) =>
  useQuery({
    queryKey: templateKeys.one(id ?? ''),
    queryFn: ({ signal }) => templates.get(id ?? '', signal),
    enabled: id !== null,
  });

/** Writes refresh every template query (lists and bodies). */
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
    duplicate: useMutation({ mutationFn: (id: string) => templates.duplicate(id), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => templates.remove(id), onSuccess }),
  };
}

/** A template's name in the UI language (the Arabic one when it has no English name). */
export function useTemplateName(): (row: { nameAr: string; nameEn: string | null }) => string {
  const { locale } = useLanguage();
  return (row) => (locale === 'en' ? (row.nameEn ?? row.nameAr) : row.nameAr);
}
