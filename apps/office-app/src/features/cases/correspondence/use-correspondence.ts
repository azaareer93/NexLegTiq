import { correspondenceApi, emailQuarantineApi } from '@nexlegtiq/shared-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiClient } from '../../auth';
import { caseKeys } from '../api/use-cases';

export const correspondenceKey = (fileId: string) => [...caseKeys.detail(fileId), 'emails'];
export const emailAddressKey = (fileId: string) => [...caseKeys.detail(fileId), 'email-address'];
export const QUARANTINE_KEY = ['ingested-emails', 'quarantine'] as const;

/** The file's inbound address (D-300); `enabled: false` while intake is off. */
export const useEmailAddress = (fileId: string) =>
  useQuery({
    queryKey: emailAddressKey(fileId),
    queryFn: ({ signal }) => correspondenceApi(apiClient, fileId).address(signal),
    staleTime: 5 * 60_000,
  });

export function useRotateEmailAddress(fileId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => correspondenceApi(apiClient, fileId).rotateAddress(),
    onSuccess: (address) => queryClient.setQueryData(emailAddressKey(fileId), address),
  });
}

export const useCorrespondence = (fileId: string) =>
  useQuery({
    queryKey: correspondenceKey(fileId),
    queryFn: ({ signal }) => correspondenceApi(apiClient, fileId).list(signal),
  });

export const useEmail = (fileId: string, emailId: string | null) =>
  useQuery({
    queryKey: [...correspondenceKey(fileId), emailId],
    queryFn: ({ signal }) => correspondenceApi(apiClient, fileId).get(emailId ?? '', signal),
    enabled: emailId !== null,
  });

/** The office's held emails (OM only); `enabled` false for everyone else, who would get 403. */
export const useQuarantine = (enabled = true) =>
  useQuery({
    queryKey: QUARANTINE_KEY,
    queryFn: ({ signal }) => emailQuarantineApi(apiClient).list(signal),
    enabled,
  });

export const useHeldEmail = (emailId: string | null) =>
  useQuery({
    queryKey: [...QUARANTINE_KEY, emailId],
    queryFn: ({ signal }) => emailQuarantineApi(apiClient).get(emailId ?? '', signal),
    enabled: emailId !== null,
  });

export function useQuarantineActions() {
  const queryClient = useQueryClient();
  const api = emailQuarantineApi(apiClient);
  const refresh = (fileId?: string) => {
    void queryClient.invalidateQueries({ queryKey: QUARANTINE_KEY });
    if (fileId) void queryClient.invalidateQueries({ queryKey: caseKeys.detail(fileId) });
  };
  return {
    accept: useMutation({
      mutationFn: (id: string) => api.accept(id),
      onSettled: (email) => refresh(email?.file?.id),
    }),
    drop: useMutation({ mutationFn: (id: string) => api.drop(id), onSettled: () => refresh() }),
  };
}
