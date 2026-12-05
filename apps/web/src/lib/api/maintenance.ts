import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  errorBodySchema,
  maintenanceDetailResponseSchema,
  maintenanceEventResponseSchema,
  maintenanceRequestResponseSchema,
  maintenanceRequestsListEnvelopeSchema,
  type AssignMaintenanceInput,
  type CreateMaintenanceRequestInput,
  type ErrorCode,
  type ErrorDetail,
  type ListMaintenanceQuery,
  type MaintenanceCommentInput,
  type MaintenanceDetailResponse,
  type MaintenanceEventResponse,
  type MaintenanceRequestResponse,
  type MaintenanceRequestsListEnvelope,
  type MaintenanceStatusChangeInput,
  type OrgMember,
  type SignedUrlQuery,
} from '@bm/shared';
import { apiFetch, ApiRequestError, getActiveOrgId, runSingleFlightRefresh } from './client';
import { keys } from './keys';
import { getFileSignedUrl } from './payments';
import { useAuth } from '../../app/auth/AuthContext';

export type MaintenanceListFilters = Partial<Omit<ListMaintenanceQuery, 'cursor'>> & {
  active?: boolean;
};

async function fetchMaintenanceRequestsPage(params: {
  filters?: MaintenanceListFilters;
  cursor?: string;
  signal?: AbortSignal;
  isRetry?: boolean;
}): Promise<MaintenanceRequestsListEnvelope> {
  const search = new URLSearchParams();
  if (params.filters?.status) search.set('status', params.filters.status);
  if (params.filters?.active !== undefined) {
    search.set('active', String(params.filters.active));
  }
  if (params.filters?.buildingId) search.set('buildingId', params.filters.buildingId);
  if (params.filters?.priority) search.set('priority', params.filters.priority);
  if (params.filters?.assignedToMe !== undefined) {
    search.set('assignedToMe', String(params.filters.assignedToMe));
  }
  if (params.filters?.limit) search.set('limit', String(params.filters.limit));
  if (params.cursor) search.set('cursor', params.cursor);

  const qs = search.toString();
  const url = qs ? `/api/maintenance?${qs}` : '/api/maintenance';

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
      return fetchMaintenanceRequestsPage({ ...params, isRetry: true });
    }

    throw new ApiRequestError(response.status, code, message, requestId, details);
  }

  const json = await response.json();
  return maintenanceRequestsListEnvelopeSchema.parse(json);
}

export function useMaintenanceRequests(filters?: MaintenanceListFilters, options?: { enabled?: boolean }) {
  const cleanFilters: Record<string, unknown> | undefined = filters
    ? Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== ''))
    : undefined;

  return useInfiniteQuery({
    queryKey: keys.maintenanceRequests(
      cleanFilters && Object.keys(cleanFilters).length > 0 ? cleanFilters : undefined,
    ),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchMaintenanceRequestsPage({ filters, cursor: pageParam, signal }),
    getNextPageParam: (lastPage) => lastPage.page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });
}

export function useMaintenanceRequest(id: string | undefined | null, options?: { enabled?: boolean }) {
  const queryClient = useQueryClient();

  return useQuery<MaintenanceDetailResponse>({
    queryKey: id ? keys.maintenanceRequest(id) : ['maintenance', 'detail', 'undefined'],
    queryFn: ({ signal }) =>
      apiFetch<MaintenanceDetailResponse>(`/api/maintenance/${id}`, {
        schema: maintenanceDetailResponseSchema,
        signal,
      }),
    placeholderData: (): MaintenanceDetailResponse | undefined => {
      if (!id) return undefined;
      const lists = queryClient.getQueriesData<InfiniteData<MaintenanceRequestsListEnvelope>>({
        queryKey: ['maintenance', 'list'],
      });
      for (const [, listData] of lists) {
        if (!listData) continue;
        for (const page of listData.pages) {
          const found = page.data.find((item) => item.id === id);
          if (found) {
            return {
              ...found,
              events: [],
              allowedActions: [],
            };
          }
        }
      }
      return undefined;
    },
    enabled: Boolean(id) && (options?.enabled ?? true),
  });
}

export function useCreateMaintenanceRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateMaintenanceRequestInput) =>
      apiFetch<MaintenanceRequestResponse>('/api/maintenance', {
        method: 'POST',
        body: data,
        schema: maintenanceRequestResponseSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
  });
}

export function useAssignMaintenance(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: AssignMaintenanceInput) =>
      apiFetch<MaintenanceRequestResponse>(`/api/maintenance/${id}/assign`, {
        method: 'POST',
        body: data,
        schema: maintenanceRequestResponseSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      void queryClient.invalidateQueries({ queryKey: keys.maintenanceRequest(id) });
    },
  });
}

export function useTransitionMaintenanceStatus(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: MaintenanceStatusChangeInput) =>
      apiFetch<MaintenanceRequestResponse>(`/api/maintenance/${id}/status`, {
        method: 'POST',
        body: data,
        schema: maintenanceRequestResponseSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      void queryClient.invalidateQueries({ queryKey: keys.maintenanceRequest(id) });
    },
  });
}

export function useAddMaintenanceComment(id: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();

  return useMutation({
    mutationFn: (data: MaintenanceCommentInput) =>
      apiFetch<MaintenanceEventResponse>(`/api/maintenance/${id}/comments`, {
        method: 'POST',
        body: data,
        schema: maintenanceEventResponseSchema,
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: keys.maintenanceRequest(id) });
      const previous = queryClient.getQueryData<MaintenanceDetailResponse>(keys.maintenanceRequest(id));

      if (previous) {
        const optimisticEvent: MaintenanceEventResponse = {
          id: `optimistic-${Date.now()}`,
          kind: 'comment',
          actor: {
            id: user?.id ?? '00000000-0000-4000-8000-000000000000',
            fullName: user?.fullName ?? 'You',
          },
          fromStatus: null,
          toStatus: null,
          body: input.body,
          fileId: input.fileId ?? null,
          createdAt: new Date().toISOString(),
        };
        queryClient.setQueryData<MaintenanceDetailResponse>(keys.maintenanceRequest(id), {
          ...previous,
          events: [...previous.events, optimisticEvent],
        });
      }

      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(keys.maintenanceRequest(id), context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.maintenanceRequest(id) });
      void queryClient.invalidateQueries({ queryKey: ['maintenance', 'list'] });
    },
  });
}

export function useFileSignedUrl(fileId: string | undefined | null, variant?: SignedUrlQuery['variant']) {
  return useQuery({
    queryKey: ['files', fileId, variant ?? 'original'],
    queryFn: () => getFileSignedUrl(fileId!, variant),
    enabled: Boolean(fileId),
    staleTime: 4 * 60_000,
  });
}

export function useLandlordCaretakers(enabled: boolean) {
  return useQuery({
    queryKey: keys.members(),
    queryFn: () => apiFetch<OrgMember[]>('/api/org/members'),
    enabled,
  });
}
