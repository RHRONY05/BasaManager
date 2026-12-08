import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { CheckCheck } from 'lucide-react';
import type { NotificationDto } from '@bm/shared';
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotificationCount,
} from '../../lib/api/notifications';
import { Skeleton } from '../../components/ui/Skeleton';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorState } from '../../components/ui/ErrorState';
import { useToast } from '../../components/ui/Toast';
import { formatDate } from '../../lib/format';

export default function NotificationsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const {
    data,
    isPending,
    isFetching,
    isFetchingNextPage,
    isError,
    error,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useNotifications();

  const { data: unreadData } = useUnreadNotificationCount();
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();

  const notifications = data?.pages.flatMap((page) => page.data) ?? [];
  const hasUnread = (unreadData?.count ?? 0) > 0 || notifications.some((item) => item.readAt === null);

  const handleRowClick = (item: NotificationDto) => {
    if (item.readAt === null) {
      markRead.mutate(item.id, {
        onError: (err) => {
          showToast(err.message || t('status.error'), 'error');
        },
      });
    }
    if (item.link && item.link.startsWith('/')) {
      navigate(item.link);
    }
  };

  const handleMarkAllRead = () => {
    markAllRead.mutate(undefined, {
      onSuccess: () => {
        showToast(t('notifications.markedAllRead'), 'success');
      },
      onError: (err) => {
        showToast(err.message || t('status.error'), 'error');
      },
    });
  };

  return (
    <div className="w-full max-w-3xl mx-auto space-y-6 min-w-0">
      <div className="page-head flex flex-wrap items-end justify-between gap-4 min-w-0">
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl font-bold text-fg break-words">{t('notifications.title')}</h1>
          <p className="text-sm text-fg-muted break-words">{t('notifications.subtitle')}</p>
        </div>

        <button
          data-writes
          type="button"
          onClick={handleMarkAllRead}
          disabled={!hasUnread || markAllRead.isPending}
          aria-busy={markAllRead.isPending}
          className="btn btn--secondary min-h-tap whitespace-nowrap shrink-0"
        >
          {markAllRead.isPending ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <CheckCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>
            {markAllRead.isPending ? t('notifications.markingAllRead') : t('notifications.markAllRead')}
          </span>
        </button>
      </div>

      {isPending ? (
        <div data-skeleton aria-busy="true" className="list">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div key={idx} className="list-row">
              <Skeleton className="h-3 w-3 rounded-full shrink-0" />
              <div className="list-row__main space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
              <Skeleton className="h-3 w-16 shrink-0" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <ErrorState message={error?.message} onRetry={() => void refetch()} />
      ) : notifications.length === 0 ? (
        <EmptyState title={t('notifications.emptyTitle')} description={t('notifications.emptyDesc')} />
      ) : (
        <div className="space-y-4">
          <div
            className={`list ${isFetching && !isFetchingNextPage ? 'opacity-60 transition-opacity' : ''}`}
            aria-busy={isFetching && !isFetchingNextPage ? 'true' : undefined}
          >
            {notifications.map((item) => {
              const isUnread = item.readAt === null;
              return (
                <button
                  data-writes
                  key={item.id}
                  type="button"
                  data-allow-wrap
                  data-testid={`notification-row-${item.id}`}
                  onClick={() => handleRowClick(item)}
                  className={`list-row w-full text-left cursor-pointer hover:bg-surface-hover ${
                    isUnread ? 'list-row--unread' : ''
                  }`}
                >
                  <span
                    className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                      isUnread ? 'bg-accent' : 'bg-transparent'
                    }`}
                    aria-label={isUnread ? t('notifications.unreadDot') : undefined}
                    aria-hidden={!isUnread}
                  />
                  <span className="list-row__main">
                    <span className="list-row__title text-sm text-fg">{item.title}</span>
                    {item.body && (
                      <span className="list-row__meta text-sm text-fg-secondary">{item.body}</span>
                    )}
                  </span>
                  <span className="list-row__end">
                    <span className="text-xs text-fg-muted whitespace-nowrap tabular-nums">
                      {formatDate(item.createdAt)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {hasNextPage ? (
            <button
              type="button"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              aria-busy={isFetchingNextPage}
              className="btn btn--secondary btn--block min-h-tap"
            >
              {isFetchingNextPage && <span className="spinner" aria-hidden="true" />}
              <span>{t('notifications.loadMore')}</span>
            </button>
          ) : (
            <p className="text-center text-xs text-fg-muted">
              {t('notifications.endOfList', { count: notifications.length })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
