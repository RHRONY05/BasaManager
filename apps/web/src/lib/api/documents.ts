import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import {
  deleteDocumentDataSchema,
  documentDtoSchema,
  signedUrlResponseSchema,
  uploadFileResponseSchema,
  type CreateDocumentRequest,
  type DocumentDto,
  type SignedUrlResponse,
  type UploadFileResponse,
} from '@bm/shared';
import { apiFetch } from './client';
import { keys } from './keys';

export function useLeaseDocuments(leaseId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: leaseId ? keys.leaseDocuments(leaseId) : ['leases', 'undefined', 'documents'],
    queryFn: () =>
      apiFetch<DocumentDto[]>(`/api/leases/${leaseId}/documents`, {
        schema: z.array(documentDtoSchema),
      }),
    enabled: Boolean(leaseId) && enabled,
  });
}

export async function uploadDocumentFile(file: File): Promise<UploadFileResponse> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('kind', 'document');

  return apiFetch<UploadFileResponse>('/api/files', {
    method: 'POST',
    body: formData,
    schema: uploadFileResponseSchema,
  });
}

export async function getDocumentSignedUrl(
  fileId: string,
  variant?: 'thumb' | 'original',
): Promise<SignedUrlResponse> {
  const qs = variant ? `?variant=${variant}` : '';
  return apiFetch<SignedUrlResponse>(`/api/files/${fileId}/url${qs}`, {
    schema: signedUrlResponseSchema,
  });
}

export function useAttachDocument(leaseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateDocumentRequest) =>
      apiFetch<DocumentDto>(`/api/leases/${leaseId}/documents`, {
        method: 'POST',
        body: data,
        schema: documentDtoSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.leaseDocuments(leaseId) });
    },
  });
}

export function useDeleteDocument(leaseId?: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (documentId: string) =>
      apiFetch<{ deleted: boolean }>(`/api/documents/${documentId}`, {
        method: 'DELETE',
        schema: deleteDocumentDataSchema,
      }),
    onSuccess: () => {
      if (leaseId) {
        void queryClient.invalidateQueries({ queryKey: keys.leaseDocuments(leaseId) });
      } else {
        void queryClient.invalidateQueries({ queryKey: ['leases'] });
      }
    },
  });
}
