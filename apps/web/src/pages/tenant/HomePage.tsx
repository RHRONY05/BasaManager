import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowRight,
  BellRing,
  Calendar,
  CheckCircle2,
  CreditCard,
  FileText,
  Home,
  Plus,
  Smartphone,
  Wrench,
} from 'lucide-react';
import { useRealtimeRooms } from '../../app/RealtimeProvider.js';
import { useActiveLease } from '../../lib/api/leases.js';
import { useBills, useDues } from '../../lib/api/billing.js';
import { useTenantDashboard } from '../../lib/api/dashboards.js';
import { useNotices } from '../../lib/api/notices.js';
import { useMaintenanceRequests } from '../../lib/api/maintenance.js';
import { useSubscribePush } from '../../lib/api/notifications.js';
import { usePublicConfig } from '../../lib/api/publicConfig.js';
import {
  getCurrentPushSubscription,
  isIosSafariNotStandalone,
  isPushSupported,
  subscribeToPush,
} from '../../lib/push.js';
import { NoticeCard } from '../../components/domain/NoticeCard.js';
import { RequestCard } from '../../components/domain/RequestCard.js';
import { Skeleton } from '../../components/ui/Skeleton.js';
import { ErrorState } from '../../components/ui/ErrorState.js';
import { useToast } from '../../components/ui/Toast.js';
import { PrefetchLink } from '../../lib/router/PrefetchLink.js';
import { formatDate, formatMoney } from '../../lib/format.js';
import { ClaimPaymentDialog } from './ClaimPaymentDialog.js';
import { PayOnlineDialog } from './PayOnlineDialog.js';

const PUSH_DISMISSED_KEY = 'bm:push-optin-dismissed';

export default function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { data: publicConfig } = usePublicConfig();
  const subscribePush = useSubscribePush();

  const {
    data: dashboard,
    isPending: dashboardPending,
    isError: dashboardError,
    error: dashboardErr,
    refetch: refetchDashboard,
  } = useTenantDashboard();

  const {
    data: lease,
    isPending: leasePending,
    isError: leaseError,
    error: leaseErr,
    refetch: refetchLease,
  } = useActiveLease();

  const {
    data: dues,
    isPending: duesPending,
    isError: duesError,
    error: duesErr,
    refetch: refetchDues,
  } = useDues();

  const { data: bills } = useBills();
  const { data: noticesData } = useNotices({ limit: 5 });
  const notices = noticesData?.pages.flatMap((p) => p.data) ?? [];
  const featuredNotice = notices.find((n) => n.pinned) ?? notices[0] ?? null;
  const {
    data: requestsData,
    isPending: requestsPending,
    isError: requestsError,
    error: requestsErr,
    refetch: refetchRequests,
  } = useMaintenanceRequests({ active: true, limit: 3 }, { enabled: Boolean(lease) });

  const openRequests = useMemo(() => requestsData?.pages.flatMap((p) => p.data) ?? [], [requestsData]);

  const requestRooms = useMemo(
    () => openRequests.map((r) => ({ type: 'request' as const, id: r.id })),
    [openRequests],
  );
  useRealtimeRooms(requestRooms);

  const isIosSafari = isIosSafariNotStandalone();
  const pushSupported = isPushSupported();
  const [dismissed, setDismissed] = useState(() => {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(PUSH_DISMISSED_KEY) === '1';
  });
  const [pushStatus, setPushStatus] = useState<'checking' | 'subscribed' | 'unsubscribed'>(
    pushSupported ? 'checking' : 'unsubscribed',
  );
  const [subscribing, setSubscribing] = useState(false);
  const [payOnlineOpen, setPayOnlineOpen] = useState(false);
  const [claimOpen, setClaimOpen] = useState(false);

  useEffect(() => {
    if (!pushSupported) return;
    let mounted = true;
    void getCurrentPushSubscription()
      .then((sub) => {
        if (mounted) {
          setPushStatus(sub ? 'subscribed' : 'unsubscribed');
        }
      })
      .catch(() => {
        if (mounted) {
          setPushStatus('unsubscribed');
        }
      });
    return () => {
      mounted = false;
    };
  }, [pushSupported]);

  const hasIssuedBill =
    (bills?.some((b) => b.status !== 'draft' && b.status !== 'void') ?? false) ||
    (dues?.bills?.length ?? 0) > 0;
  const showPushCard =
    !dismissed && hasIssuedBill && (isIosSafari || (pushSupported && pushStatus === 'unsubscribed'));

  const handleDismissPush = () => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PUSH_DISMISSED_KEY, '1');
    }
    setDismissed(true);
  };

  const handleEnablePush = async () => {
    setSubscribing(true);
    try {
      const vapidKey = publicConfig?.vapidPublicKey;
      if (!vapidKey) {
        throw new Error(t('push.enableFailed'));
      }
      const payload = await subscribeToPush(vapidKey);
      await subscribePush.mutateAsync(payload);
      setPushStatus('subscribed');
      showToast(t('push.enabledToast'), 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('push.enableFailed');
      showToast(msg, 'error');
    } finally {
      setSubscribing(false);
    }
  };

  const isPending = leasePending || (duesPending && dashboardPending);
  const totalDuePoisha = dashboard?.dues?.totalPoisha ?? dues?.totalPoisha ?? 0;
  const billCount = dashboard?.dues?.billCount ?? dues?.bills?.length ?? 0;
  const nextDueDate = dashboard?.dues?.nextDueDate ?? dues?.bills?.[0]?.dueDate ?? null;
  const isOverdue = dashboard?.dues?.overdue ?? dues?.bills?.[0]?.overdue ?? false;
  const hasDues = totalDuePoisha > 0;

  return (
    <div className="space-y-6 max-w-xl min-w-0">
      <div className="space-y-1">
        <p className="text-xs uppercase tracking-wider text-fg-muted font-bold">{t('headings.tenantHome')}</p>
        <h1 className="t-title text-fg break-words">{t('tenantPortal.welcomeTitle')}</h1>
      </div>

      {leaseError || (duesError && dashboardError) ? (
        <ErrorState
          message={leaseErr?.message || dashboardErr?.message || duesErr?.message || t('status.error')}
          onRetry={() => {
            void refetchLease();
            void refetchDues();
            void refetchDashboard();
          }}
        />
      ) : isPending ? (
        <div data-skeleton aria-busy="true" className="space-y-4">
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : lease ? (
        <div className="space-y-4">
          {/* Signature Tenant Due Card */}
          {hasDues ? (
            <section
              className={`due-card ${isOverdue ? 'due-card--overdue' : ''}`}
              aria-labelledby="tenant-due-heading"
              data-testid="tenant-due-card"
            >
              {isOverdue && (
                <div className="due-card__strip">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t('billing.status.overdue')}</span>
                </div>
              )}

              <div className="due-card__top">
                <div className="space-y-1 min-w-0">
                  <div className="due-card__meta">
                    <CreditCard className="h-4 w-4 text-accent shrink-0" aria-hidden="true" />
                    <h2
                      id="tenant-due-heading"
                      className="text-xs font-bold uppercase tracking-wider text-fg-muted"
                    >
                      {t('billing.totalDue')}
                    </h2>
                  </div>
                  {billCount > 0 && (
                    <p className="text-xs text-fg-muted">
                      {t('dashboard.tenantBillCount', { count: billCount })}
                    </p>
                  )}
                </div>

                {isOverdue && (
                  <span className="badge badge--danger" data-testid="tenant-overdue-badge">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    <span>{t('billing.status.overdue')}</span>
                  </span>
                )}
              </div>

              <div className="hero-total">
                <p className="amount amount--hero text-fg" data-testid="tenant-due-total">
                  {formatMoney(totalDuePoisha)}
                </p>
                {nextDueDate && (
                  <p
                    className={`due-card__when ${isOverdue ? 'due-card__when--late' : ''}`}
                    data-testid="tenant-due-date"
                  >
                    <Calendar className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {t('billing.dueDate')}: {formatDate(nextDueDate)}
                    </span>
                  </p>
                )}
                {dues && dues.creditPoisha > 0 && (
                  <p className="text-xs text-success-text font-medium mt-1">
                    {t('billing.creditApplied')}: {formatMoney(dues.creditPoisha)}
                  </p>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={() => setPayOnlineOpen(true)}
                  className="btn btn--primary min-h-tap flex-1"
                  data-testid="tenant-pay-now"
                >
                  {t('billing.payNow')}
                </button>
                <button
                  type="button"
                  onClick={() => setClaimOpen(true)}
                  className="btn btn--secondary min-h-tap flex-1"
                  data-testid="tenant-paid-another-way"
                >
                  {t('billing.paidAnotherWay')}
                </button>
              </div>

              <div className="flex justify-end">
                <PrefetchLink to="/t/bills" className="btn btn--link">
                  {t('dashboard.tenantViewBills')}
                </PrefetchLink>
              </div>
            </section>
          ) : (
            <section
              className="due-card due-card--paid"
              aria-labelledby="tenant-paid-heading"
              data-testid="tenant-due-card"
            >
              <div className="due-card__top">
                <div className="flex items-center gap-3 min-w-0">
                  <CheckCircle2 className="h-6 w-6 text-success-primary shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <h2 id="tenant-paid-heading" className="font-bold text-base text-fg">
                      {t('billing.allPaid')}
                    </h2>
                    <p className="text-sm text-fg-muted">{t('billing.allPaidDesc')}</p>
                    <p className="text-xs text-fg-secondary mt-1" data-testid="tenant-next-bill-date">
                      {nextDueDate
                        ? `${t('billing.dueDate')}: ${formatDate(nextDueDate)}`
                        : t('dashboard.tenantNextBill')}
                    </p>
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <PrefetchLink to="/t/bills" className="btn btn--secondary min-h-tap">
                  <span>{t('dashboard.tenantViewBills')}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </PrefetchLink>
              </div>
            </section>
          )}

          {/* Lease Card */}
          <div className="card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Home className="h-5 w-5 text-accent shrink-0" aria-hidden="true" />
                <h2 className="font-bold text-base text-fg break-words">
                  {t('leases.unitWithLabel', { label: lease.unit?.label ?? '—' })}
                  {lease.unit?.buildingName ? ` · ${lease.unit.buildingName}` : ''}
                </h2>
              </div>
              <span
                className={`badge capitalize ${
                  lease.status === 'active'
                    ? 'badge--success'
                    : lease.status === 'notice' || lease.status === 'pending'
                      ? 'badge--warning'
                      : 'badge--neutral'
                }`}
              >
                {t(`leases.status.${lease.status}`)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 py-2 border-y border-border/50 text-sm">
              <div>
                <span className="text-xs text-fg-muted">{t('tenantPortal.monthlyRent')}</span>
                <p className="font-bold num text-fg">{formatMoney(lease.monthlyRentPoisha)}</p>
              </div>
              <div>
                <span className="text-xs text-fg-muted">{t('tenantPortal.depositHeld')}</span>
                <p className="font-bold num text-accent">{formatMoney(lease.depositHeldPoisha)}</p>
              </div>
            </div>

            <PrefetchLink to="/t/lease" className="btn btn--secondary min-h-tap w-full">
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>{t('tenantPortal.leaseTitle')}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </PrefetchLink>
          </div>

          {featuredNotice ? (
            <section
              className="space-y-3"
              aria-labelledby="tenant-home-notice-h"
              data-testid="tenant-home-notice"
            >
              <div className="section-head">
                <h2 id="tenant-home-notice-h">{t('notices.homeHeading')}</h2>
                <PrefetchLink to="/t/notices" className="btn btn--link">
                  {t('notices.allNotices')}
                </PrefetchLink>
              </div>
              <NoticeCard notice={featuredNotice} compact headingLevel="h3" />
            </section>
          ) : (
            dashboard?.latestNotice && (
              <section
                className="space-y-3"
                aria-labelledby="tenant-home-notice-h"
                data-testid="tenant-home-notice"
              >
                <div className="section-head">
                  <h2 id="tenant-home-notice-h">{t('notices.homeHeading')}</h2>
                  <PrefetchLink to="/t/notices" className="btn btn--link">
                    {t('notices.allNotices')}
                  </PrefetchLink>
                </div>
                <PrefetchLink to="/t/notices" className="card card--tight no-underline text-fg">
                  <div className="row-between">
                    <h3 className="font-semibold text-sm text-fg break-words">
                      {dashboard.latestNotice.title}
                    </h3>
                    <span className="text-xs text-fg-muted shrink-0">
                      {formatDate(dashboard.latestNotice.createdAt)}
                    </span>
                  </div>
                </PrefetchLink>
              </section>
            )
          )}

          {showPushCard && (
            <section
              className="card card--tight push-card"
              aria-labelledby="push-optin-heading"
              data-testid="push-optin-card"
            >
              <span className="push-card__icon">
                {isIosSafari ? (
                  <Smartphone className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <BellRing className="h-5 w-5" aria-hidden="true" />
                )}
              </span>
              <div className="space-y-2 flex-1 min-w-0">
                <h2 id="push-optin-heading" className="text-sm font-semibold text-fg break-words">
                  {isIosSafari ? t('push.iosTitle') : t('push.optInTitle')}
                </h2>
                <p className="text-sm text-fg-secondary break-words">
                  {isIosSafari ? t('push.iosDesc') : t('push.optInDesc')}
                </p>
                <div className="btn-row">
                  {!isIosSafari && (
                    <button
                      data-writes
                      type="button"
                      onClick={() => void handleEnablePush()}
                      disabled={subscribing}
                      aria-busy={subscribing}
                      className="btn btn--secondary min-h-tap whitespace-nowrap"
                    >
                      {subscribing ? t('push.enabling') : t('push.turnOn')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleDismissPush}
                    className="btn btn--ghost min-h-tap whitespace-nowrap"
                  >
                    {t('push.notNow')}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Open Maintenance Requests */}
          <section className="space-y-3" aria-labelledby="tenant-open-requests-h">
            <div className="row-between">
              <h2 id="tenant-open-requests-h" className="text-base font-bold text-fg flex items-center gap-2">
                <Wrench className="h-4 w-4 text-accent" aria-hidden="true" />
                <span>{t('maintenance.tenantHomeOpenRequests')}</span>
              </h2>
              <PrefetchLink to="/t/requests" className="btn btn--link shrink-0">
                {t('maintenance.viewAllRequests')}
              </PrefetchLink>
            </div>

            {requestsPending ? (
              <div data-skeleton aria-busy="true" className="list">
                <Skeleton className="h-16 w-full" />
              </div>
            ) : requestsError ? (
              <ErrorState message={requestsErr?.message} onRetry={() => void refetchRequests()} />
            ) : openRequests.length === 0 ? (
              <div className="card card--tight flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span className="text-sm text-fg-muted">{t('maintenance.noOpenRequests')}</span>
                <PrefetchLink to="/t/requests/new" className="btn btn--secondary min-h-tap shrink-0">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{t('maintenance.reportProblem')}</span>
                </PrefetchLink>
              </div>
            ) : (
              <div className="list" aria-label={t('maintenance.tenantHomeOpenRequests')}>
                {openRequests.slice(0, 3).map((req) => (
                  <RequestCard
                    key={req.id}
                    request={req}
                    variant="row"
                    onSelect={(id) => navigate(`/t/requests/${id}`)}
                  />
                ))}
              </div>
            )}
          </section>

          <PayOnlineDialog
            leaseId={lease.id}
            dueAmountPoisha={totalDuePoisha}
            isOpen={payOnlineOpen}
            onClose={() => setPayOnlineOpen(false)}
          />
          <ClaimPaymentDialog
            leaseId={lease.id}
            defaultAmountTaka={totalDuePoisha > 0 ? Math.round(totalDuePoisha / 100) : undefined}
            isOpen={claimOpen}
            onClose={() => setClaimOpen(false)}
            onSuccess={() => {
              void refetchDues();
              void refetchDashboard();
            }}
          />
        </div>
      ) : (
        <div className="card p-6 text-center space-y-2">
          <p className="text-base font-semibold text-fg">{t('tenantPortal.noActiveLease')}</p>
          <p className="text-sm text-fg-muted">{t('tenantPortal.noActiveLeaseDesc')}</p>
        </div>
      )}
    </div>
  );
}
