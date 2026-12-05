import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowRight, Clock, Receipt, Wrench } from 'lucide-react';
import type { MaintenancePriority } from '@bm/shared';
import { useRealtimeRooms } from '../../app/RealtimeProvider';
import { useBuildings } from '../../lib/api/buildings';
import { useCaretakerDashboard } from '../../lib/api/dashboards';
import { useMaintenanceRequests } from '../../lib/api/maintenance';
import { RequestCard } from '../../components/domain/RequestCard';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';

const PRIORITY_RANK: Record<MaintenancePriority, number> = {
  urgent: 0,
  normal: 1,
  low: 2,
};

export default function TodayPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const { data: buildings = [], isError: buildingsError, refetch: refetchBuildings } = useBuildings();
  const {
    data: dashboard,
    isPending: dashboardPending,
    isError: dashboardError,
  } = useCaretakerDashboard();

  const { data, isPending, isError, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useMaintenanceRequests({
      assignedToMe: true,
      active: true,
      limit: 50,
    });

  const rooms = useMemo(() => buildings.map((b) => ({ type: 'building' as const, id: b.id })), [buildings]);
  useRealtimeRooms(rooms);

  const assignedRequests = useMemo(() => {
    const all = data?.pages.flatMap((p) => p.data) ?? [];
    return [...all].sort((a, b) => {
      const prioDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (prioDiff !== 0) return prioDiff;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }, [data]);

  const pendingClaims =
    dashboard && typeof dashboard.pendingClaims === 'number' ? dashboard.pendingClaims : 0;
  const readingsMissing =
    dashboard && typeof dashboard.readingsMissing === 'number' ? dashboard.readingsMissing : 0;

  return (
    <div className="space-y-6 max-w-4xl min-w-0">
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="t-title text-fg">{t('headings.today')}</h1>
        </div>
        <PrefetchLink to="/c/maintenance" className="btn btn--secondary min-h-tap shrink-0">
          <Wrench aria-hidden="true" />
          <span>{t('maintenance.caretakerOpenBoard')}</span>
        </PrefetchLink>
      </div>

      {/* Quick status strip from GET /api/dashboard/caretaker */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <PrefetchLink
          to="/c/payments"
          className="card card--tight hover:bg-surface-hover transition-colors no-underline text-fg"
          data-testid="caretaker-pending-claims-card"
        >
          <div className="row-between">
            <span className="row">
              <Clock className="h-5 w-5 text-warning-primary shrink-0" aria-hidden="true" />
              <span className="font-semibold text-sm">{t('maintenance.caretakerPendingClaims')}</span>
            </span>
            {dashboardError ? (
              <span
                className="badge badge--warning num"
                data-testid="claims-error"
                title={t('status.error')}
                aria-label={t('status.error')}
              >
                &ndash;
              </span>
            ) : dashboardPending ? (
              <Skeleton className="h-6 w-10 rounded-full" />
            ) : (
              <span className="badge badge--warning num" data-testid="claims-count">
                {pendingClaims}
              </span>
            )}
          </div>
        </PrefetchLink>

        <PrefetchLink
          to="/c/billing"
          className="card card--tight hover:bg-surface-hover transition-colors no-underline text-fg"
          data-testid="caretaker-readings-card"
        >
          <div className="row-between">
            <div className="space-y-0.5 min-w-0">
              <div className="row">
                <Receipt className="h-5 w-5 text-accent shrink-0" aria-hidden="true" />
                <span className="font-semibold text-sm">{t('dashboard.caretakerReadingsMissing')}</span>
              </div>
              {!dashboardError && !dashboardPending && (
                <p className="text-xs text-fg-muted">
                  {readingsMissing > 0
                    ? t('dashboard.caretakerReadingsAction')
                    : t('dashboard.caretakerReadingsAllDone')}
                </p>
              )}
            </div>
            {dashboardError ? (
              <span
                className="badge badge--warning num"
                data-testid="readings-error"
                title={t('status.error')}
                aria-label={t('status.error')}
              >
                &ndash;
              </span>
            ) : dashboardPending ? (
              <Skeleton className="h-6 w-10 rounded-full" />
            ) : (
              <span
                className={`badge ${readingsMissing > 0 ? 'badge--warning' : 'badge--success'} num`}
                data-testid="readings-count"
              >
                {readingsMissing}
              </span>
            )}
          </div>
          <div className="flex items-center justify-end text-xs text-accent-text font-semibold gap-1">
            <span>{t('nav.billing')}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </div>
        </PrefetchLink>
      </div>

      {buildingsError && <ErrorState onRetry={() => void refetchBuildings()} />}

      {/* My assigned requests by priority */}
      <section className="space-y-3" aria-labelledby="my-assigned-heading">
        <div className="row-between">
          <h2 id="my-assigned-heading" className="t-section text-fg">
            {t('maintenance.caretakerAssignedTitle')}
          </h2>
          <PrefetchLink to="/c/maintenance" className="btn btn--link shrink-0">
            {t('maintenance.viewAllRequests')}
          </PrefetchLink>
        </div>

        {isPending && !data ? (
          <div data-skeleton aria-busy="true" className="list">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : isError ? (
          <ErrorState message={error?.message} onRetry={() => void refetch()} />
        ) : assignedRequests.length === 0 ? (
          <EmptyState
            title={t('maintenance.caretakerAssignedEmpty')}
            action={
              <PrefetchLink to="/c/maintenance" className="btn btn--secondary min-h-tap">
                {t('maintenance.caretakerOpenBoard')}
              </PrefetchLink>
            }
          />
        ) : (
          <div className="list" aria-label={t('maintenance.caretakerAssignedTitle')}>
            {assignedRequests.map((req) => (
              <RequestCard
                key={req.id}
                request={req}
                variant="row"
                onSelect={(id) => navigate(`/c/maintenance?request=${encodeURIComponent(id)}`)}
              />
            ))}
            {hasNextPage && (
              <button
                type="button"
                onClick={() => void fetchNextPage()}
                disabled={isFetchingNextPage}
                aria-busy={isFetchingNextPage}
                className="btn btn--secondary btn--block min-h-tap"
              >
                {isFetchingNextPage && <span className="spinner" aria-hidden="true" />}
                <span>{t('maintenance.loadMore')}</span>
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
