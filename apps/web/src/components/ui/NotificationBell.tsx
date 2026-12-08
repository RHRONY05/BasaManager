import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bell } from 'lucide-react';
import type { NotificationDto } from '@bm/shared';
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotificationCount,
} from '../../lib/api/notifications';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from './Skeleton';
import { ErrorState } from './ErrorState';
import { useToast } from './Toast';
import { formatDate } from '../../lib/format';

export function NotificationBell() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement>(null);

  const { data: unreadData } = useUnreadNotificationCount();
  const unreadCount = unreadData?.count ?? 0;

  const {
    data: notificationsData,
    isPending,
    isError,
    error,
    refetch,
  } = useNotifications({ limit: 5, enabled: isOpen });

  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();

  const items = notificationsData?.pages.flatMap((page) => page.data).slice(0, 5) ?? [];

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleItemClick = (item: NotificationDto) => {
    if (item.readAt === null) {
      markRead.mutate(item.id, {
        onError: (err) => {
          showToast(err.message || t('status.error'), 'error');
        },
      });
    }
    setIsOpen(false);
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

  const ariaLabel =
    unreadCount > 0
      ? t('notifications.ariaLabelUnread', { count: unreadCount })
      : t('notifications.ariaLabel');

  return (
    <span className="bell relative inline-flex shrink-0" ref={containerRef}>
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        className="icon-btn min-h-tap min-w-tap"
        data-testid="notification-bell-button"
      >
        <Bell className="h-5 w-5" aria-hidden="true" />
      </button>

      {unreadCount > 0 && (
        <span className="bell__count" aria-hidden="true" data-testid="notification-bell-count">
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}

      {isOpen && (
        <div
          role="dialog"
          aria-label={t('notifications.title')}
          data-testid="notification-bell-popover"
          className="fixed inset-x-3 top-16 md:absolute md:inset-x-auto md:right-0 md:top-full md:mt-2 md:w-96 rounded-lg border border-border bg-surface shadow-lg z-50 overflow-hidden"
        >
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border-muted">
            <h2 className="text-sm font-bold text-fg">{t('notifications.title')}</h2>
            {unreadCount > 0 && (
              <button
                data-writes
                type="button"
                onClick={handleMarkAllRead}
                disabled={markAllRead.isPending}
                aria-busy={markAllRead.isPending}
                className="inline-flex items-center justify-center min-h-tap px-2 text-xs font-semibold text-accent-text hover:underline whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {markAllRead.isPending ? t('notifications.markingAllRead') : t('notifications.markAllRead')}
              </button>
            )}
          </div>

          <div className="max-h-96 overflow-y-auto">
            {isPending ? (
              <div data-skeleton aria-busy="true" className="p-3 space-y-3">
                <div className="flex items-start gap-3">
                  <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                  <div className="flex-1 space-y-1.5 min-w-0">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                  <div className="flex-1 space-y-1.5 min-w-0">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </div>
              </div>
            ) : isError ? (
              <div className="p-3">
                <ErrorState message={error?.message} onRetry={() => void refetch()} />
              </div>
            ) : items.length === 0 ? (
              <div className="p-6 text-center text-sm text-fg-muted">{t('notifications.emptyTitle')}</div>
            ) : (
              <div className="divide-y divide-border-muted">
                {items.map((item) => {
                  const isUnread = item.readAt === null;
                  return (
                    <button
                      data-writes
                      key={item.id}
                      type="button"
                      data-allow-wrap
                      onClick={() => handleItemClick(item)}
                      className={`w-full text-left flex items-start gap-3 px-4 py-3 min-h-tap hover:bg-surface-hover transition-colors cursor-pointer ${
                        isUnread ? 'list-row--unread' : ''
                      }`}
                    >
                      <span
                        className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${
                          isUnread ? 'bg-accent' : 'bg-transparent'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="flex-1 min-w-0 space-y-0.5">
                        <span className="block text-sm font-semibold text-fg break-words">{item.title}</span>
                        {item.body && (
                          <span className="block text-xs text-fg-secondary line-clamp-2 break-words">
                            {item.body}
                          </span>
                        )}
                        <span className="block text-xs text-fg-muted tabular-nums">
                          {formatDate(item.createdAt)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <PrefetchLink
            to="/notifications"
            onClick={() => setIsOpen(false)}
            className="flex items-center justify-center min-h-tap px-4 py-2 text-sm font-semibold text-accent-text hover:bg-surface-hover border-t border-border-muted transition-colors whitespace-nowrap"
          >
            {t('notifications.viewAll')}
          </PrefetchLink>
        </div>
      )}
    </span>
  );
}
