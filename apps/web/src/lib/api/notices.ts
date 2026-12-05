import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  deleteNoticeDataSchema,
  errorBodySchema,
  noticeDtoSchema,
  noticesListResponseSchema,
  type CreateNoticeRequest,
  type ErrorCode,
  type ErrorDetail,
  type NoticeDto,
  type NoticesListResponse,
  type UpdateNoticeRequest,
} from '@bm/shared';
import { apiFetch, ApiRequestError, getActiveOrgId, runSingleFlightRefresh } from './client';
import { keys } from './keys';

async function fetchNoticesPage(params: {
  buildingId?: string;
  cursor?: string;
  limit: number;
  signal?: AbortSignal;
  isRetry?: boolean;
}): Promise<NoticesListResponse> {
  const search = new URLSearchParams();
  if (params.buildingId) search.set('buildingId', params.buildingId);
  if (params.cursor) search.set('cursor', params.cursor);
  search.set('limit', String(params.limit));
  const url = `/api/notices?${search.toString()}`;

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
      // Non-JSON error body fallback
    }

    if (response.status === 401 && code === 'UNAUTHENTICATED' && !params.isRetry) {
      await runSingleFlightRefresh(url);
      return fetchNoticesPage({ ...params, isRetry: true });
    }

    throw new ApiRequestError(response.status, code, message, requestId, details);
  }

  const json = await response.json();
  return noticesListResponseSchema.parse(json);
}

export function useNotices(options?: { buildingId?: string; limit?: number; enabled?: boolean }) {
  const limit = options?.limit ?? 25;
  const buildingId = options?.buildingId || undefined;
  const filterKey =
    buildingId || limit !== 25
      ? { ...(buildingId ? { buildingId } : {}), ...(limit !== 25 ? { limit } : {}) }
      : undefined;

  return useInfiniteQuery({
    queryKey: keys.notices(filterKey),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchNoticesPage({ buildingId, cursor: pageParam, limit, signal }),
    getNextPageParam: (lastPage) => lastPage.page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
}

export function useCreateNotice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateNoticeRequest) =>
      apiFetch<NoticeDto>('/api/notices', {
        method: 'POST',
        body: data,
        schema: noticeDtoSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notices'] });
    },
  });
}

export function useUpdateNotice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateNoticeRequest }) =>
      apiFetch<NoticeDto>(`/api/notices/${id}`, {
        method: 'PATCH',
        body: data,
        schema: noticeDtoSchema,
      }),
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: ['notices'] });
      const previousLists = queryClient.getQueriesData<InfiniteData<NoticesListResponse>>({
        queryKey: ['notices'],
      });

      for (const [queryKey, cached] of previousLists) {
        if (!cached) continue;
        let changed = false;
        const nextPages = cached.pages.map((page) => ({
          ...page,
          data: page.data.map((item) => {
            if (item.id !== id) return item;
            changed = true;
            return {
              ...item,
              ...(data.title !== undefined ? { title: data.title } : {}),
              ...(data.body !== undefined ? { body: data.body } : {}),
              ...(data.pinned !== undefined ? { pinned: data.pinned } : {}),
              ...(data.expiresAt !== undefined ? { expiresAt: data.expiresAt } : {}),
            };
          }),
        }));
        if (changed) {
          queryClient.setQueryData(queryKey, { ...cached, pages: nextPages });
        }
      }

      return { previousLists };
    },
    onError: (_err, _vars, context) => {
      if (!context) return;
      for (const [queryKey, cached] of context.previousLists) {
        queryClient.setQueryData(queryKey, cached);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['notices'] });
    },
  });
}

export function useDeleteNotice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ deleted: boolean }>(`/api/notices/${id}`, {
        method: 'DELETE',
        schema: deleteNoticeDataSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notices'] });
    },
  });
}
