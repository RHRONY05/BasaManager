import { useTranslation } from 'react-i18next';
import { useNotices } from '../../lib/api/notices';
import { NoticeCard } from '../../components/domain/NoticeCard';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';

export default function NoticesPage() {
  const { t } = useTranslation();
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
  } = useNotices();

  const notices = data?.pages.flatMap((page) => page.data) ?? [];
  const isRefreshing = isFetching && !isFetchingNextPage;

  return (
    <div className="space-y-6 max-w-2xl mx-auto min-w-0">
      <div className="space-y-1 min-w-0">
        <h1 className="text-2xl sm:text-3xl font-bold text-fg break-words">{t('notices.title')}</h1>
        <p className="text-sm text-fg-secondary break-words">{t('notices.tenantSubtitle')}</p>
      </div>

      {isPending ? (
        <div data-skeleton aria-busy="true" className="space-y-3">
          <Skeleton className="h-32 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
        </div>
      ) : isError ? (
        <ErrorState message={error?.message ?? t('status.error')} onRetry={() => void refetch()} />
      ) : notices.length === 0 ? (
        <div className="card">
          <EmptyState title={t('notices.tenantEmptyTitle')} description={t('notices.tenantEmptyDesc')} />
        </div>
      ) : (
        <div
          className={`space-y-3 ${isRefreshing ? 'opacity-60 transition-opacity' : ''}`}
          aria-busy={isRefreshing ? 'true' : undefined}
        >
          {notices.map((notice) => (
            <NoticeCard key={notice.id} notice={notice} headingLevel="h2" />
          ))}

          {hasNextPage && (
            <button
              type="button"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              aria-busy={isFetchingNextPage}
              className="btn btn--secondary btn--block"
            >
              {isFetchingNextPage && <span className="spinner" aria-hidden="true" />}
              <span>{t('notices.loadMore')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
