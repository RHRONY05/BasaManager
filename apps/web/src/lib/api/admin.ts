import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import type { z } from 'zod';
import {
  adminHealthDtoSchema,
  adminOrgStatusDtoSchema,
  adminOrgsResponseSchema,
  errorBodySchema,
  type AdminHealthDto,
  type AdminOrgStatusDto,
  type ErrorCode,
  type ErrorDetail,
} from '@bm/shared';
import { apiFetch, ApiRequestError, getActiveOrgId, runSingleFlightRefresh } from './client';
import { keys } from './keys';

export type AdminOrgsResponse = z.infer<typeof adminOrgsResponseSchema>;

async function fetchAdminOrgsPage(params: {
  q?: string;
  cursor?: string;
  limit: number;
  signal?: AbortSignal;
  isRetry?: boolean;
}): Promise<AdminOrgsResponse> {
  const search = new URLSearchParams();
  if (params.q?.trim()) search.set('q', params.q.trim());
  if (params.cursor) search.set('cursor', params.cursor);
  search.set('limit', String(params.limit));
  const url = `/api/admin/orgs?${search.toString()}`;

  const headers: Record<string, string> = {};
  const orgId = getActiveOrgId();
  if (orgId) {
    headers['X-Org-Id'] = orgId;
  }

  const response = await fetch(url, {
    method: 'GET',
    credentials: 'same-origin',
    signal: params.signal,
    headers,
  });

  if (!response.ok) {
    let code: ErrorCode | 'INTERNAL' = 'INTERNAL';
    let message = response.statusText || 'An error occurred';
    let requestId = 'unknown';
    let details: ErrorDetail[] | undefined;

    try {
      const json = await response.json();
      const parsed = errorBodySchema.safeParse(json);
      if (parsed.success) {
        code = parsed.data.error.code;
        message = parsed.data.error.message;
        requestId = parsed.data.error.requestId;
        details = parsed.data.error.details;
      }
    } catch {
      // Fallback for non-JSON error body
    }

    if (response.status === 401 && !params.isRetry) {
      await runSingleFlightRefresh(url);
      return fetchAdminOrgsPage({ ...params, isRetry: true });
    }

    throw new ApiRequestError(response.status, code, message, requestId, details);
  }

  const json = await response.json();
  return adminOrgsResponseSchema.parse(json);
}

export function useAdminOrgs(filters?: { q?: string; limit?: number }) {
  const limit = filters?.limit ?? 50;
  const q = filters?.q?.trim() || undefined;
  return useInfiniteQuery<
    AdminOrgsResponse,
    ApiRequestError,
    InfiniteData<AdminOrgsResponse, string | undefined>,
    ReturnType<typeof keys.adminOrgs>,
    string | undefined
  >({
    queryKey: keys.adminOrgs({ ...(q ? { q } : {}), limit }),
    initialPageParam: undefined,
    queryFn: ({ pageParam, signal }) => fetchAdminOrgsPage({ q, cursor: pageParam, limit, signal }),
    getNextPageParam: (lastPage) => lastPage.page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useSuspendOrg() {
  const queryClient = useQueryClient();
  return useMutation<AdminOrgStatusDto, ApiRequestError, { orgId: string; reason: string }>({
    mutationFn: ({ orgId, reason }) =>
      apiFetch<AdminOrgStatusDto>(`/api/admin/orgs/${encodeURIComponent(orgId)}/suspend`, {
        method: 'POST',
        body: { reason },
        schema: adminOrgStatusDtoSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'orgs'] });
      void queryClient.invalidateQueries({ queryKey: keys.adminHealth() });
    },
  });
}

export function useReactivateOrg() {
  const queryClient = useQueryClient();
  return useMutation<AdminOrgStatusDto, ApiRequestError, { orgId: string; reason?: string }>({
    mutationFn: ({ orgId, reason }) =>
      apiFetch<AdminOrgStatusDto>(`/api/admin/orgs/${encodeURIComponent(orgId)}/reactivate`, {
        method: 'POST',
        body: reason ? { reason } : {},
        schema: adminOrgStatusDtoSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'orgs'] });
      void queryClient.invalidateQueries({ queryKey: keys.adminHealth() });
    },
  });
}

export function adminHealthQueryOptions() {
  return queryOptions<AdminHealthDto>({
    queryKey: keys.adminHealth(),
    queryFn: ({ signal }) =>
      apiFetch<AdminHealthDto>('/api/admin/health', {
        schema: adminHealthDtoSchema,
        signal,
      }),
  });
}

export function useAdminHealth() {
  return useQuery(adminHealthQueryOptions());
}
