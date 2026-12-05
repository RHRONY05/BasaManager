import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Building2,
  Check,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Plus,
  Receipt,
  Send,
  Wrench,
} from 'lucide-react';
import type { MaintenancePriority } from '@bm/shared';
import { useAuth } from '../../app/auth/AuthContext';
import { useRealtimeRooms } from '../../app/RealtimeProvider';
import { useBuildings } from '../../lib/api/buildings';
import { useBills } from '../../lib/api/billing';
import { useLandlordDashboard } from '../../lib/api/dashboards';
import { useMaintenanceRequests } from '../../lib/api/maintenance';
import { usePayments } from '../../lib/api/payments';
import { formatDate, formatMoney, formatMonth } from '../../lib/format';
import { CollectionChart } from '../../components/domain/CollectionChart';
import { RequestCard } from '../../components/domain/RequestCard';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { AddBuildingDialog } from './AddBuildingDialog';

const PRIORITY_RANK: Record<MaintenancePriority, number> = {
  urgent: 0,
  normal: 1,
  low: 2,
};

function currentDhakaYearMonth(): string {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  }).format(new Date());
  return formatted.slice(0, 7);
}

function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const parts = yearMonth.split('-');
  const year = Number(parts[0] ?? 2026);
  const month = Number(parts[1] ?? 1);
  const dt = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export default function DashboardPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { activeOrg, user } = useAuth();
  const [selectedMonth, setSelectedMonth] = useState<string>(currentDhakaYearMonth);
  const [isAddBuildingOpen, setIsAddBuildingOpen] = useState(false);

  const {
    data: buildings,
    isPending: buildingsPending,
    isError: buildingsError,
    error: buildingsErr,
    refetch: refetchBuildings,
  } = useBuildings();

  const hasBuildings = Boolean(buildings && buildings.length > 0);

  const {
    data: dashboard,
    isPending: dashboardPending,
    isFetching: dashboardFetching,
    isError: dashboardError,
    error: dashboardErr,
    refetch: refetchDashboard,
  } = useLandlordDashboard(selectedMonth, { enabled: hasBuildings });

  const { data: draftBills = [] } = useBills(
    { status: 'draft', month: selectedMonth },
    { enabled: hasBuildings },
  );
  const { data: pendingClaims = [] } = usePayments(
    { status: 'pending_claim' },
    { enabled: hasBuildings },
  );
  const { data: requestsData } = useMaintenanceRequests(
    { active: true, limit: 20 },
    { enabled: hasBuildings },
  );

  const buildingRooms = useMemo(
    () => (buildings ?? []).map((b) => ({ type: 'building' as const, id: b.id })),
    [buildings],
  );
  useRealtimeRooms(buildingRooms);

  const prioritizedRequests = useMemo(() => {
    const all = requestsData?.pages.flatMap((p) => p.data) ?? [];
    return [...all]
      .sort((a, b) => {
        const prioDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        if (prioDiff !== 0) return prioDiff;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      })
      .slice(0, 5);
  }, [requestsData]);

  const orgName = activeOrg?.orgName ?? t('appName');

  if (buildingsError) {
    return (
      <ErrorState
        message={buildingsErr?.message ?? t('status.error')}
        onRetry={() => void refetchBuildings()}
      />
    );
  }

  if (buildingsPending) {
    return (
      <div className="space-y-6 max-w-6xl min-w-0">
        <div className="page-head">
          <div className="page-head__text">
            <h1 className="t-title text-fg break-words">{t('headings.dashboard')}</h1>
            <p className="text-sm text-fg-muted">{t('dashboard.overviewFor', { orgName })}</p>
          </div>
        </div>
        <div data-skeleton aria-busy="true" className="space-y-6">
          <div className="kpis">
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
          </div>
          <Skeleton className="h-72 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  // First-run experience: no buildings added yet
  if (!hasBuildings) {
    return (
      <div className="space-y-6 max-w-5xl min-w-0">
        <section className="space-y-1">
          <p className="text-xs uppercase tracking-wider text-fg-muted font-bold">
            {t('onboarding.welcome')}
          </p>
          <h1 className="t-title text-fg break-words">{t('onboarding.setupTitle', { orgName })}</h1>
          <p className="text-sm text-fg-muted">{t('onboarding.setupDesc')}</p>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Onboarding Checklist (Left 2 cols) */}
          <div className="lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-fg">{t('onboarding.gettingStarted')}</h2>
              <span className="text-xs text-fg-muted font-semibold">
                {t('onboarding.progress', { done: 1, total: 5 })}
              </span>
            </div>

            <div className="meter" role="img" aria-label={t('onboarding.progress', { done: 1, total: 5 })}>
              <span style={{ width: '20%' }} />
            </div>

            <ol className="checklist">
              <li className="check-step check-step--done">
                <span className="check-step__n">
                  <Check className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="check-step__body">
                  <span className="font-semibold text-sm text-fg">{t('onboarding.step1Title')}</span>
                  <span className="text-xs text-fg-muted">
                    {t('onboarding.step1Desc', { email: user?.email ?? '' })}
                  </span>
                </div>
              </li>

              <li className="check-step check-step--current">
                <span className="check-step__n">2</span>
                <div className="check-step__body">
                  <span className="font-semibold text-sm text-fg">{t('onboarding.step2Title')}</span>
                  <span className="text-xs text-fg-muted">{t('onboarding.step2Desc')}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAddBuildingOpen(true)}
                  className="btn btn--primary min-h-tap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{t('buildings.addBuilding')}</span>
                </button>
              </li>

              <li className="check-step">
                <span className="check-step__n">3</span>
                <div className="check-step__body">
                  <span className="font-semibold text-sm text-fg">{t('onboarding.step3Title')}</span>
                  <span className="text-xs text-fg-muted">{t('onboarding.step3Desc')}</span>
                </div>
              </li>

              <li className="check-step">
                <span className="check-step__n">4</span>
                <div className="check-step__body">
                  <span className="font-semibold text-sm text-fg">{t('onboarding.step4Title')}</span>
                  <span className="text-xs text-fg-muted">{t('onboarding.step4Desc')}</span>
                </div>
              </li>

              <li className="check-step">
                <span className="check-step__n">5</span>
                <div className="check-step__body">
                  <span className="font-semibold text-sm text-fg">{t('onboarding.step5Title')}</span>
                  <span className="text-xs text-fg-muted">{t('onboarding.step5Desc')}</span>
                </div>
              </li>
            </ol>
          </div>

          <aside className="card p-5 space-y-4">
            <div>
              <h2 className="font-bold text-sm text-fg">{t('onboarding.previewTitle')}</h2>
              <p className="text-xs text-fg-muted mt-1">{t('onboarding.previewDesc')}</p>
            </div>

            <div className="due-card shadow-sm">
              <div className="due-card__top">
                <span className="font-bold text-sm text-fg">{t('onboarding.sampleNovember')}</span>
                <span className="badge badge--info">
                  <Send className="h-3 w-3" aria-hidden="true" />
                  <span>{t('billing.status.issued')}</span>
                </span>
              </div>

              <div className="ledger ledger--sm">
                <div className="ledger__row">
                  <span className="ledger__label">{t('onboarding.sampleRent')}</span>
                  <span className="ledger__leader" />
                  <span className="ledger__amount">৳12,000</span>
                </div>
                <div className="ledger__row">
                  <span className="ledger__label">{t('onboarding.sampleService')}</span>
                  <span className="ledger__leader" />
                  <span className="ledger__amount">৳3,080</span>
                </div>
                <div className="ledger__row">
                  <span className="ledger__label">{t('onboarding.sampleElec')}</span>
                  <span className="ledger__leader" />
                  <span className="ledger__amount">৳1,395</span>
                  <span className="ledger__explain">{t('onboarding.sampleElecExplain')}</span>
                </div>
                <div className="ledger__total">
                  <span className="ledger__total-label">{t('onboarding.sampleTotal')}</span>
                  <span className="ledger__total-amount">৳16,475</span>
                </div>
              </div>
            </div>

            <p className="text-xs text-fg-muted italic">{t('onboarding.previewDisclaimer')}</p>
          </aside>
        </div>

        <AddBuildingDialog isOpen={isAddBuildingOpen} onClose={() => setIsAddBuildingOpen(false)} />
      </div>
    );
  }

  const collectedPercent =
    dashboard && dashboard.billedPoisha > 0
      ? Math.min(100, Math.round((dashboard.collectedPoisha / dashboard.billedPoisha) * 100))
      : 0;
  const occupancyPercent =
    dashboard && dashboard.occupancy.totalUnits > 0
      ? Math.round((dashboard.occupancy.occupiedUnits / dashboard.occupancy.totalUnits) * 100)
      : 0;

  return (
    <div className="space-y-6 max-w-6xl min-w-0">
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="t-title text-fg break-words">{t('headings.dashboard')}</h1>
          <p className="text-sm text-fg-muted">{t('dashboard.overviewFor', { orgName })}</p>
        </div>

        <div className="page-head__actions">
          <div className="month-picker" role="group" aria-label={t('dashboard.monthSelectorLabel')}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSelectedMonth((m) => shiftYearMonth(m, -1))}
              aria-label={t('dashboard.prevMonth')}
              data-testid="month-prev"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="month-picker__label" data-testid="month-label">
              {formatMonth(selectedMonth)}
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSelectedMonth((m) => shiftYearMonth(m, 1))}
              aria-label={t('dashboard.nextMonth')}
              data-testid="month-next"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {dashboardError ? (
        <ErrorState
          message={dashboardErr?.message ?? t('status.error')}
          onRetry={() => void refetchDashboard()}
        />
      ) : dashboardPending || !dashboard ? (
        <div data-skeleton aria-busy="true" className="space-y-6">
          <div className="kpis">
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
          </div>
          <Skeleton className="h-72 w-full rounded-lg" />
        </div>
      ) : (
        <div className={`space-y-6 ${dashboardFetching ? 'is-refreshing' : ''}`}>
          {/* KPI Cards */}
          <div className="kpis">
            <div className="kpi" data-testid="kpi-billed">
              <span className="kpi__label">
                <Receipt className="h-4 w-4 text-accent shrink-0" aria-hidden="true" />
                <span>{t('dashboard.billedLabel')}</span>
              </span>
              <span className="kpi__value">{formatMoney(dashboard.billedPoisha)}</span>
              <span className="kpi__meta">{formatMonth(dashboard.month)}</span>
            </div>

            <div className="kpi" data-testid="kpi-collected">
              <span className="kpi__label">
                <CreditCard className="h-4 w-4 text-success-primary shrink-0" aria-hidden="true" />
                <span>{t('dashboard.collectedLabel')}</span>
              </span>
              <span className="kpi__value text-success-text">{formatMoney(dashboard.collectedPoisha)}</span>
              <div className="space-y-1.5">
                <span className="kpi__meta">
                  {t('dashboard.ofBilled', { percent: collectedPercent })}
                </span>
                <div className="meter meter--success" aria-hidden="true">
                  <span style={{ width: `${collectedPercent}%` }} />
                </div>
              </div>
            </div>

            <div className="kpi" data-testid="kpi-outstanding">
              <span className="kpi__label">
                <AlertTriangle className="h-4 w-4 text-warning-primary shrink-0" aria-hidden="true" />
                <span>{t('dashboard.outstandingLabel')}</span>
              </span>
              <span
                className={`kpi__value ${dashboard.outstandingPoisha > 0 ? 'text-danger-text' : 'text-fg'}`}
              >
                {formatMoney(dashboard.outstandingPoisha)}
              </span>
              <span className="kpi__meta">
                {dashboard.overdueCount > 0
                  ? t('dashboard.overdueCount', { count: dashboard.overdueCount })
                  : t('dashboard.noOverdue')}
              </span>
            </div>

            <div className="kpi" data-testid="kpi-occupancy">
              <span className="kpi__label">
                <Building2 className="h-4 w-4 text-accent shrink-0" aria-hidden="true" />
                <span>{t('dashboard.occupancyLabel')}</span>
              </span>
              <span className="kpi__value">{occupancyPercent}%</span>
              <span className="kpi__meta">
                {t('dashboard.occupiedOfTotal', {
                  occupied: dashboard.occupancy.occupiedUnits,
                  total: dashboard.occupancy.totalUnits,
                })}
              </span>
            </div>
          </div>

          {/* 6-Month Chart + Needs You */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <div className="lg:col-span-2 min-w-0">
              <CollectionChart history={dashboard.history} currentMonth={dashboard.month} />
            </div>

            <section className="space-y-3 min-w-0" aria-labelledby="needs-you-heading">
              <h2 id="needs-you-heading" className="text-lg font-bold text-fg">
                {t('dashboard.needsYouHeading')}
              </h2>

              <div className="card card--tight" data-testid="needs-drafts">
                <div className="row-between">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold text-sm text-fg">
                      {draftBills.length > 0
                        ? t('dashboard.draftsWaitingTitle', { count: draftBills.length })
                        : t('dashboard.draftsWaitingNone')}
                    </p>
                    <p className="text-xs text-fg-muted">{formatMonth(selectedMonth)}</p>
                  </div>
                  <span
                    className={`badge ${draftBills.length > 0 ? 'badge--warning' : 'badge--neutral'} num`}
                  >
                    {draftBills.length}
                  </span>
                </div>
                <PrefetchLink to="/l/billing" className="btn btn--secondary min-h-tap w-full">
                  <span>{t('dashboard.reviewDrafts')}</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </PrefetchLink>
              </div>

              <div className="card card--tight" data-testid="needs-claims">
                <div className="row-between">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold text-sm text-fg">
                      {pendingClaims.length > 0
                        ? t('dashboard.pendingClaimsTitle', { count: pendingClaims.length })
                        : t('dashboard.pendingClaimsNone')}
                    </p>
                  </div>
                  <span
                    className={`badge ${pendingClaims.length > 0 ? 'badge--warning' : 'badge--neutral'} num`}
                  >
                    {pendingClaims.length}
                  </span>
                </div>
                <PrefetchLink to="/l/payments" className="btn btn--secondary min-h-tap w-full">
                  <span>{t('dashboard.reviewClaims')}</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </PrefetchLink>
              </div>

              <div className="card card--tight" data-testid="needs-requests">
                <div className="row-between">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold text-sm text-fg">
                      {t('dashboard.openRequestsTitle', { count: dashboard.openRequests.total })}
                    </p>
                    <p className="text-xs text-fg-muted">
                      {t('dashboard.openRequestsBreakdown', {
                        urgent: dashboard.openRequests.urgent,
                        normal: dashboard.openRequests.normal,
                        low: dashboard.openRequests.low,
                      })}
                    </p>
                  </div>
                  <span
                    className={`badge ${dashboard.openRequests.urgent > 0 ? 'badge--danger' : 'badge--neutral'} num`}
                  >
                    {dashboard.openRequests.total}
                  </span>
                </div>
                <PrefetchLink to="/l/maintenance" className="btn btn--secondary min-h-tap w-full">
                  <Wrench className="h-4 w-4" aria-hidden="true" />
                  <span>{t('dashboard.viewBoard')}</span>
                </PrefetchLink>
              </div>
            </section>
          </div>

          {/* Pending Claims + Urgent/Oldest Requests */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <section className="space-y-3 min-w-0" aria-labelledby="dash-claims-heading">
              <div className="section-head">
                <h2 id="dash-claims-heading">{t('dashboard.pendingClaimsList')}</h2>
                <PrefetchLink to="/l/payments" className="btn btn--link shrink-0">
                  {t('dashboard.reviewClaims')}
                </PrefetchLink>
              </div>

              {pendingClaims.length === 0 ? (
                <div className="card card--tight text-sm text-fg-muted">{t('dashboard.noPendingClaims')}</div>
              ) : (
                <div className="list">
                  {pendingClaims.slice(0, 5).map((claim) => {
                    const methodLabel =
                      claim.method === 'cash'
                        ? t('payments.methodCash')
                        : claim.method === 'bkash'
                          ? t('payments.methodBkash')
                          : claim.method === 'nagad'
                            ? t('payments.methodNagad')
                            : t('payments.methodBank');
                    const claimTitle =
                      [claim.tenantName, claim.unitLabel ? `Unit ${claim.unitLabel}` : null]
                        .filter(Boolean)
                        .join(' · ') ||
                      claim.reference ||
                      methodLabel;
                    return (
                      <PrefetchLink key={claim.id} to="/l/payments" className="list-row">
                        <div className="list-row__main">
                          <span className="list-row__title">{claimTitle}</span>
                          <span className="list-row__meta">
                            {methodLabel}
                            {claim.reference ? ` · ${claim.reference}` : ''} · {formatDate(claim.paidOn)}
                          </span>
                        </div>
                        <div className="list-row__end">
                          <span className="font-bold num text-fg">{formatMoney(claim.amountPoisha)}</span>
                          <span className="badge badge--warning">{t('payments.pendingStatus')}</span>
                        </div>
                      </PrefetchLink>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="space-y-3 min-w-0" aria-labelledby="dash-requests-heading">
              <div className="section-head">
                <h2 id="dash-requests-heading">{t('dashboard.urgentRequestsList')}</h2>
                <PrefetchLink to="/l/maintenance" className="btn btn--link shrink-0">
                  {t('dashboard.viewBoard')}
                </PrefetchLink>
              </div>

              {prioritizedRequests.length === 0 ? (
                <div className="card card--tight text-sm text-fg-muted">{t('dashboard.noUrgentRequests')}</div>
              ) : (
                <div className="list">
                  {prioritizedRequests.map((req) => (
                    <RequestCard
                      key={req.id}
                      request={req}
                      variant="row"
                      onSelect={(id) => navigate(`/l/maintenance?request=${encodeURIComponent(id)}`)}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      <AddBuildingDialog isOpen={isAddBuildingOpen} onClose={() => setIsAddBuildingOpen(false)} />
    </div>
  );
}
