import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { z } from 'zod';
import {
  deletePushSubscriptionDataSchema,
  errorBodySchema,
  markAllReadDataSchema,
  notificationDtoSchema,
  notificationPreferenceItemSchema,
  notificationsListResponseSchema,
  pushSubscriptionDtoSchema,
  unreadCountDataSchema,
  type DeletePushSubscriptionRequest,
  type ErrorCode,
  type ErrorDetail,
  type NotificationDto,
  type NotificationPreferenceItem,
  type NotificationsListResponse,
  type PushSubscriptionDto,
  type PushSubscriptionRequest,
  type UpdateNotificationPreferencesRequest,
} from '@bm/shared';
import { apiFetch, ApiRequestError, getActiveOrgId } from './client';
import { keys } from './keys';

type MarkAllReadData = z.infer<typeof markAllReadDataSchema>;
type DeletePushSubscriptionData = z.infer<typeof deletePushSubscriptionDataSchema>;

async function fetchNotificationsPage(params: {
  cursor?: string;
  limit: number;
  signal?: AbortSignal;
  isRetry?: boolean;
}): Promise<NotificationsListResponse> {
  const search = new URLSearchParams();
  if (params.cursor) search.set('cursor', params.cursor);
  search.set('limit', String(params.limit));
  const url = `/api/notifications?${search.toString()}`;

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
      await apiFetch('/api/auth/refresh', { method: 'POST', _isRetry: true });
      return fetchNotificationsPage({ ...params, isRetry: true });
    }

    throw new ApiRequestError(response.status, code, message, requestId, details);
  }

  const json = await response.json();
  return notificationsListResponseSchema.parse(json);
}

export function useNotifications(options?: { limit?: number; enabled?: boolean }) {
  const limit = options?.limit ?? 25;
  return useInfiniteQuery({
    queryKey: keys.notifications(limit !== 25 ? { limit } : undefined),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchNotificationsPage({ cursor: pageParam, limit, signal }),
    getNextPageParam: (lastPage) => lastPage.page.nextCursor ?? undefined,
    enabled: options?.enabled ?? true,
  });
}

export function useUnreadNotificationCount(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: keys.unreadNotificationCount(),
    queryFn: ({ signal }) =>
      apiFetch<{ count: number }>('/api/notifications/unread-count', {
        schema: unreadCountDataSchema,
        signal,
      }),
    enabled: options?.enabled ?? true,
  });
}

export function useMarkNotificationRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<NotificationDto>(`/api/notifications/${id}/read`, {
        method: 'POST',
        schema: notificationDtoSchema,
      }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['notifications'] });

      const previousLists = queryClient.getQueriesData<InfiniteData<NotificationsListResponse>>({
        queryKey: keys.notifications(),
      });
      const previousCount = queryClient.getQueryData<{ count: number }>(keys.unreadNotificationCount());

      let wasUnread = false;
      const nowIso = new Date().toISOString();

      for (const [queryKey, data] of previousLists) {
        if (!data) continue;
        let changed = false;
        const nextPages = data.pages.map((page) => ({
          ...page,
          data: page.data.map((item) => {
            if (item.id === id && item.readAt === null) {
              wasUnread = true;
              changed = true;
              return { ...item, readAt: nowIso };
            }
            return item;
          }),
        }));
        if (changed) {
          queryClient.setQueryData(queryKey, { ...data, pages: nextPages });
        }
      }

      if (wasUnread && previousCount) {
        queryClient.setQueryData(keys.unreadNotificationCount(), {
          count: Math.max(0, previousCount.count - 1),
        });
      }

      return { previousLists, previousCount };
    },
    onError: (_err, _id, context) => {
      if (!context) return;
      for (const [queryKey, data] of context.previousLists) {
        queryClient.setQueryData(queryKey, data);
      }
      if (context.previousCount !== undefined) {
        queryClient.setQueryData(keys.unreadNotificationCount(), context.previousCount);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.notifications() });
      void queryClient.invalidateQueries({ queryKey: keys.unreadNotificationCount() });
    },
  });
}

export function useMarkAllNotificationsRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () =>
      apiFetch<MarkAllReadData>('/api/notifications/read-all', {
        method: 'POST',
        schema: markAllReadDataSchema,
      }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['notifications'] });

      const previousLists = queryClient.getQueriesData<InfiniteData<NotificationsListResponse>>({
        queryKey: keys.notifications(),
      });
      const previousCount = queryClient.getQueryData<{ count: number }>(keys.unreadNotificationCount());

      const nowIso = new Date().toISOString();
      for (const [queryKey, data] of previousLists) {
        if (!data) continue;
        queryClient.setQueryData(queryKey, {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            data: page.data.map((item) => (item.readAt === null ? { ...item, readAt: nowIso } : item)),
          })),
        });
      }

      queryClient.setQueryData(keys.unreadNotificationCount(), { count: 0 });

      return { previousLists, previousCount };
    },
    onError: (_err, _vars, context) => {
      if (!context) return;
      for (const [queryKey, data] of context.previousLists) {
        queryClient.setQueryData(queryKey, data);
      }
      if (context.previousCount !== undefined) {
        queryClient.setQueryData(keys.unreadNotificationCount(), context.previousCount);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.notifications() });
      void queryClient.invalidateQueries({ queryKey: keys.unreadNotificationCount() });
    },
  });
}

const notificationPreferencesArraySchema = z.array(notificationPreferenceItemSchema);

export function useNotificationPreferences() {
  return useQuery({
    queryKey: keys.notificationPreferences(),
    queryFn: ({ signal }) =>
      apiFetch<NotificationPreferenceItem[]>('/api/notification-preferences', {
        schema: notificationPreferencesArraySchema,
        signal,
      }),
  });
}

export function useUpdateNotificationPreferences() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: UpdateNotificationPreferencesRequest) =>
      apiFetch<NotificationPreferenceItem[]>('/api/notification-preferences', {
        method: 'PUT',
        body: data,
        schema: notificationPreferencesArraySchema,
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: keys.notificationPreferences() });
      const previous = queryClient.getQueryData<NotificationPreferenceItem[]>(keys.notificationPreferences());

      if (previous) {
        const next = previous.map((item) => {
          if (item.locked) return item;
          const updates = input.preferences.filter((p) => p.type === item.type);
          if (updates.length === 0) return item;
          const updated = { ...item };
          for (const u of updates) {
            if (u.channel === 'in_app') updated.inApp = u.enabled;
            else if (u.channel === 'email') updated.email = u.enabled;
            else if (u.channel === 'push') updated.push = u.enabled;
          }
          return updated;
        });
        queryClient.setQueryData(keys.notificationPreferences(), next);
      }

      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(keys.notificationPreferences(), context.previous);
      }
    },
    onSuccess: (data) => {
      queryClient.setQueryData(keys.notificationPreferences(), data);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keys.notificationPreferences() });
    },
  });
}

export function useSubscribePush() {
  return useMutation({
    mutationFn: (data: PushSubscriptionRequest) =>
      apiFetch<PushSubscriptionDto>('/api/push/subscriptions', {
        method: 'POST',
        body: data,
        schema: pushSubscriptionDtoSchema,
      }),
  });
}

export function useUnsubscribePush() {
  return useMutation({
    mutationFn: (data: DeletePushSubscriptionRequest) =>
      apiFetch<DeletePushSubscriptionData>('/api/push/subscriptions', {
        method: 'DELETE',
        body: data,
        schema: deletePushSubscriptionDataSchema,
      }),
  });
}
