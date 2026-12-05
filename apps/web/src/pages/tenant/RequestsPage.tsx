import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import type { MaintenanceStatus } from '@bm/shared';
import { useRealtimeRoom } from '../../app/RealtimeProvider';
import { useActiveLease } from '../../lib/api/leases';
import { useMaintenanceRequests } from '../../lib/api/maintenance';
import { RequestCard } from '../../components/domain/RequestCard';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { preloadRoute } from '../../lib/router/preload';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';

type TenantFilter = 'all' | 'active' | 'resolved' | 'closed';

export default function RequestsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<TenantFilter>('all');

  useEffect(() => {
    void preloadRoute('/t/requests/new');
  }, []);

  const { data: lease } = useActiveLease();
  useRealtimeRoom('building', lease?.unit?.buildingId);

  const apiStatus: MaintenanceStatus | undefined =
    filter === 'resolved' || filter === 'closed' ? filter : undefined;

  const {
    data,
    isPending,
    isFetching,
    isError,
    error,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch,
  } = useMaintenanceRequests({ status: apiStatus, limit: 50 });

  const items = useMemo(() => {
    const all = data?.pages.flatMap((p) => p.data) ?? [];
    if (filter === 'active') {
      return all.filter((r) => r.status === 'open' || r.status === 'assigned' || r.status === 'in_progress');
    }
    return all;
  }, [data, filter]);

  return (
    <div className="space-y-6 max-w-xl min-w-0">
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="t-title text-fg">{t('headings.tenantRequests')}</h1>
        </div>
        <PrefetchLink to="/t/requests/new" className="btn btn--primary shrink-0">
          <Plus aria-hidden="true" />
          <span>{t('maintenance.newRequest')}</span>
        </PrefetchLink>
      </div>

      <div className="chips" role="group" aria-label={t('maintenance.filterStatus')} data-scroll-x>
        {(
          [
            ['all', t('maintenance.filterAll')],
            ['active', t('maintenance.filterActive')],
            ['resolved', t('maintenance.status.resolved')],
            ['closed', t('maintenance.status.closed')],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className="chip chip--tap"
          >
            {label}
          </button>
        ))}
      </div>

      {isPending && !data ? (
        <div data-skeleton aria-busy="true" className="list">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : isError ? (
        <ErrorState message={error?.message} onRetry={() => void refetch()} />
      ) : items.length === 0 ? (
        <div className={isFetching ? 'is-refreshing' : undefined} aria-busy={isFetching}>
          <EmptyState
            title={t('maintenance.emptyTitle')}
            description={t('maintenance.emptyTenantDesc')}
            action={
              <PrefetchLink to="/t/requests/new" className="btn btn--primary">
                <Plus aria-hidden="true" />
                <span>{t('maintenance.newRequest')}</span>
              </PrefetchLink>
            }
          />
        </div>
      ) : (
        <div className={`space-y-4${isFetching ? ' is-refreshing' : ''}`} aria-busy={isFetching}>
          <div className="list" aria-label={t('maintenance.listAriaLabel')}>
            {items.map((req) => (
              <RequestCard
                key={req.id}
                request={req}
                variant="row"
                onSelect={(id) => navigate(`/t/requests/${id}`)}
              />
            ))}
          </div>

          {hasNextPage && (
            <button
              type="button"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              aria-busy={isFetchingNextPage}
              className="btn btn--secondary btn--block"
            >
              {isFetchingNextPage && <span className="spinner" aria-hidden="true" />}
              <span>{t('maintenance.loadMore')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
