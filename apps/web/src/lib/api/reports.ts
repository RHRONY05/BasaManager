import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import {
  createStatementDataSchema,
  signedUrlRenderingSchema,
  signedUrlResponseSchema,
  type CreateStatementData,
  type CreateStatementRequest,
  type SignedUrlRendering,
  type SignedUrlResponse,
} from '@bm/shared';
import { apiFetch } from './client';
import { keys } from './keys';

export const statementFileUrlSchema = z.union([signedUrlResponseSchema, signedUrlRenderingSchema]);
export type StatementFileUrlResult = SignedUrlResponse | SignedUrlRendering;

export function isSignedUrlReady(res: StatementFileUrlResult | undefined): res is SignedUrlResponse {
  return Boolean(res && 'url' in res && typeof res.url === 'string');
}

export function useCreateStatement() {
  return useMutation<CreateStatementData, Error, CreateStatementRequest>({
    mutationFn: (payload) =>
      apiFetch<CreateStatementData>('/api/reports/statements', {
        method: 'POST',
        body: payload,
        schema: createStatementDataSchema,
      }),
  });
}

export function statementFileUrlQueryOptions(fileId: string | null) {
  return queryOptions<StatementFileUrlResult>({
    queryKey: keys.fileUrl(fileId ?? 'none'),
    queryFn: ({ signal }) =>
      apiFetch<StatementFileUrlResult>(`/api/files/${encodeURIComponent(fileId ?? '')}/url`, {
        schema: statementFileUrlSchema,
        signal,
      }),
    enabled: Boolean(fileId),
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false;
      return isSignedUrlReady(query.state.data) ? false : 1000;
    },
  });
}

export function useStatementFileUrl(fileId: string | null) {
  return useQuery(statementFileUrlQueryOptions(fileId));
}
