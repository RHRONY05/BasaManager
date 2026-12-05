import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import {
  Home,
  FileText,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  CreditCard,
  BellRing,
  Smartphone,
  Wrench,
  Plus,
} from 'lucide-react';
import { useRealtimeRooms } from '../../app/RealtimeProvider.js';
import { useActiveLease } from '../../lib/api/leases.js';
import { useBills, useDues } from '../../lib/api/billing.js';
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
import { formatMoney } from '../../lib/format.js';

const PUSH_DISMISSED_KEY = 'bm:push-optin-dismissed';

export default function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { data: publicConfig } = usePublicConfig();
  const subscribePush = useSubscribePush();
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

  if (leaseError || duesError) {
    const msg = leaseErr?.message || duesErr?.message || t('status.error');
    return (
      <ErrorState
        message={msg}
        onRetry={() => {
          void refetchLease();
          void refetchDues();
        }}
      />
    );
  }

  const isPending = leasePending || duesPending;
  const hasDues = dues && dues.totalPoisha > 0;
  const oldestDueBill = dues?.bills[0];

  return (
    <div className="space-y-6 max-w-xl min-w-0">
      <div className="space-y-1">
        <p className="text-xs uppercase tracking-wider text-fg-muted font-bold">{t('headings.tenantHome')}</p>
        <h1 className="text-2xl font-bold text-fg break-words">{t('tenantPortal.welcomeTitle')}</h1>
      </div>

      {isPending ? (
        <div data-skeleton aria-busy="true" className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : lease ? (
        <div className="space-y-4">
          {/* Big Due Card */}
          {hasDues ? (
            <div className="card p-5 space-y-4 bg-accent/5 border-accent/30">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CreditCard className="h-5 w-5 text-accent" />
                  <span className="text-xs font-bold uppercase tracking-wider text-fg-muted">
                    {t('billing.totalDue')}
                  </span>
                </div>
                {oldestDueBill?.overdue && (
                  <span className="badge badge--danger text-xs flex items-center gap-1">
                    <AlertCircle className="h-3 w-3" />
                    {t('billing.status.overdue')}
                  </span>
                )}
              </div>

              <div>
                <p className="text-3xl font-extrabold num text-fg">{formatMoney(dues.totalPoisha)}</p>
                {oldestDueBill?.dueDate && (
                  <p className="text-xs text-fg-muted mt-1">
                    {t('billing.dueDate')}: {oldestDueBill.dueDate}
                  </p>
                )}
                {dues.creditPoisha > 0 && (
                  <p className="text-xs text-success font-medium mt-1">
                    {t('billing.creditApplied')}: {formatMoney(dues.creditPoisha)}
                  </p>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <PrefetchLink
                  to="/t/bills"
                  className="btn btn--primary btn--sm flex-1 text-center justify-center"
                >
                  {t('billing.payNow')}
                </PrefetchLink>
                <PrefetchLink
                  to="/t/bills"
                  className="btn btn--secondary btn--sm flex-1 text-center justify-center"
                >
                  {t('billing.paidAnotherWay')}
                </PrefetchLink>
              </div>
            </div>
          ) : (
            <div className="card p-5 flex items-center justify-between gap-3 bg-success/5 border-success/30">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="h-6 w-6 text-success shrink-0" />
                <div>
                  <h2 className="font-bold text-sm text-fg">{t('billing.allPaid')}</h2>
                  <p className="text-xs text-fg-muted">{t('billing.allPaidDesc')}</p>
                </div>
              </div>
              <PrefetchLink
                to="/t/bills"
                className="text-xs text-accent hover:underline font-semibold shrink-0"
              >
                {t('headings.tenantBills')}
              </PrefetchLink>
            </div>
          )}

          {/* Lease Card */}
          <div className="card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Home className="h-5 w-5 text-accent" />
                <h2 className="font-bold text-base text-fg">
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

            <PrefetchLink to="/t/lease" className="btn btn--secondary btn--sm w-full">
              <FileText className="h-4 w-4 mr-1.5" />
              {t('tenantPortal.leaseTitle')}
              <ArrowRight className="h-4 w-4 ml-1.5" />
            </PrefetchLink>
          </div>

          {featuredNotice && (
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
                <PrefetchLink to="/t/requests/new" className="btn btn--secondary shrink-0">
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
