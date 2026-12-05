import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Ban, Play, Search, ShieldCheck, X } from 'lucide-react';
import type { AdminOrgDto } from '@bm/shared';
import { useAdminOrgs, useReactivateOrg, useSuspendOrg } from '../../lib/api/admin';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';
import { formatDate } from '../../lib/format';

type StatusFilter = 'all' | 'active' | 'suspended';

interface ActionTarget {
  org: AdminOrgDto;
  mode: 'suspend' | 'reactivate';
}

export default function AdminPage() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const dialogTitleId = useId();
  const reasonId = useId();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [actionTarget, setActionTarget] = useState<ActionTarget | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && actionTarget) {
        setActionTarget(null);
      }
    }
    if (actionTarget) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [actionTarget]);

  const {
    data,
    isPending,
    isFetching,
    isError,
    error,
    refetch,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  } = useAdminOrgs({ q: debouncedQuery || undefined, limit: 50 });

  const suspendOrg = useSuspendOrg();
  const reactivateOrg = useReactivateOrg();

  const allOrgs = useMemo(() => data?.pages.flatMap((p) => p.data) ?? [], [data]);
  const counts = useMemo(() => {
    let active = 0;
    let suspended = 0;
    for (const org of allOrgs) {
      if (org.status === 'suspended') suspended += 1;
      else active += 1;
    }
    return { all: allOrgs.length, active, suspended };
  }, [allOrgs]);

  const filteredOrgs = useMemo(() => {
    if (statusFilter === 'all') return allOrgs;
    return allOrgs.filter((org) => org.status === statusFilter);
  }, [allOrgs, statusFilter]);

  const openActionDialog = (org: AdminOrgDto, mode: 'suspend' | 'reactivate') => {
    setActionTarget({ org, mode });
    setReason('');
    setReasonError(null);
  };

  const handleConfirmAction = async (e: FormEvent) => {
    e.preventDefault();
    if (!actionTarget) return;

    const trimmedReason = reason.trim();
    if (actionTarget.mode === 'suspend' && trimmedReason.length < 3) {
      setReasonError(t('admin.reasonMinError'));
      return;
    }
    setReasonError(null);

    try {
      if (actionTarget.mode === 'suspend') {
        await suspendOrg.mutateAsync({ orgId: actionTarget.org.id, reason: trimmedReason });
        showToast(t('admin.suspendedToast', { name: actionTarget.org.name }), 'success');
      } else {
        await reactivateOrg.mutateAsync({
          orgId: actionTarget.org.id,
          reason: trimmedReason || undefined,
        });
        showToast(t('admin.reactivatedToast', { name: actionTarget.org.name }), 'success');
      }
      setActionTarget(null);
    } catch (err) {
      setReasonError(err instanceof Error ? err.message : t('status.error'));
    }
  };

  const isMutating = suspendOrg.isPending || reactivateOrg.isPending;

  return (
    <div className="space-y-6 max-w-6xl min-w-0">
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="t-title text-fg break-words">{t('admin.title')}</h1>
          <p className="text-sm text-fg-muted">{t('admin.subtitle')}</p>
        </div>

        <div className="page-head__actions">
          <PrefetchLink to="/a/health" className="btn btn--secondary min-h-tap shrink-0">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{t('admin.systemHealth')}</span>
          </PrefetchLink>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="chips" role="group" aria-label={t('admin.colStatus')} data-scroll-x>
          <button
            type="button"
            className="chip chip--tap"
            aria-pressed={statusFilter === 'all'}
            onClick={() => setStatusFilter('all')}
            data-testid="filter-all"
          >
            <span>{t('admin.filterAll')}</span>
            <span className="tab__count num">{counts.all}</span>
          </button>
          <button
            type="button"
            className="chip chip--tap"
            aria-pressed={statusFilter === 'active'}
            onClick={() => setStatusFilter('active')}
            data-testid="filter-active"
          >
            <span>{t('admin.filterActive')}</span>
            <span className="tab__count num">{counts.active}</span>
          </button>
          <button
            type="button"
            className="chip chip--tap"
            aria-pressed={statusFilter === 'suspended'}
            onClick={() => setStatusFilter('suspended')}
            data-testid="filter-suspended"
          >
            <span>{t('admin.filterSuspended')}</span>
            <span className="tab__count num">{counts.suspended}</span>
          </button>
        </div>

        <div className="relative w-full sm:w-72 shrink-0">
          <Search
            className="h-4 w-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            id="admin-org-search"
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('admin.searchPlaceholder')}
            aria-label={t('admin.searchLabel')}
            className="input pl-9"
            data-testid="admin-org-search"
          />
        </div>
      </div>

      {isError ? (
        <ErrorState message={error?.message ?? t('status.error')} onRetry={() => void refetch()} />
      ) : isPending && !data ? (
        <div data-skeleton aria-busy="true" className="space-y-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : filteredOrgs.length === 0 ? (
        <EmptyState title={t('admin.emptyTitle')} description={t('admin.emptyDesc')} />
      ) : (
        <div className={`space-y-4 ${isFetching ? 'is-refreshing' : ''}`}>
          {/* Desktop Table */}
          <div className="hidden md:block table-wrap" data-scroll-x>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('admin.colOrg')}</th>
                  <th scope="col">{t('admin.colStatus')}</th>
                  <th scope="col" className="r">
                    {t('admin.colBuildings')}
                  </th>
                  <th scope="col" className="r">
                    {t('admin.colUnits')}
                  </th>
                  <th scope="col" className="r">
                    {t('admin.colLeases')}
                  </th>
                  <th scope="col" className="r">
                    {t('admin.colMembers')}
                  </th>
                  <th scope="col">{t('admin.colCreated')}</th>
                  <th scope="col" className="r">
                    {t('admin.colActions')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredOrgs.map((org) => (
                  <tr key={org.id} data-testid={`org-row-${org.id}`} data-org-id={org.id}>
                    <td>
                      <div className="cell-stack">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-fg">{org.name}</span>
                          {org.isDemo && <span className="badge badge--neutral">{t('admin.demoBadge')}</span>}
                        </div>
                        <span className="cell-meta">{org.slug}</span>
                      </div>
                    </td>
                    <td>
                      <span
                        className={`badge ${
                          org.status === 'suspended' ? 'badge--danger' : 'badge--success'
                        }`}
                      >
                        {org.status === 'suspended' ? t('admin.statusSuspended') : t('admin.statusActive')}
                      </span>
                    </td>
                    <td className="r mono num">{org.buildingCount}</td>
                    <td className="r mono num">{org.unitCount}</td>
                    <td className="r mono num">{org.activeLeaseCount}</td>
                    <td className="r mono num">{org.memberCount}</td>
                    <td className="mono">{formatDate(org.createdAt)}</td>
                    <td className="r">
                      {org.status === 'suspended' ? (
                        <button
                          type="button"
                          onClick={() => openActionDialog(org, 'reactivate')}
                          className="btn btn--secondary btn--sm"
                          data-testid={`reactivate-btn-${org.id}`}
                          data-action="reactivate"
                        >
                          <Play className="h-4 w-4" aria-hidden="true" />
                          <span>{t('admin.reactivateBtn')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openActionDialog(org, 'suspend')}
                          className="btn btn--danger-ghost btn--sm"
                          data-testid={`suspend-btn-${org.id}`}
                          data-action="suspend"
                        >
                          <Ban className="h-4 w-4" aria-hidden="true" />
                          <span>{t('admin.suspendBtn')}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile List Cards */}
          <div className="md:hidden list">
            {filteredOrgs.map((org) => (
              <div
                key={org.id}
                data-org-id={org.id}
                className="p-4 border-b border-border-muted last:border-b-0 space-y-3"
              >
                <div className="flex items-start justify-between gap-2 min-w-0">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-fg break-words">{org.name}</span>
                      {org.isDemo && <span className="badge badge--neutral">{t('admin.demoBadge')}</span>}
                    </div>
                    <p className="text-xs text-fg-muted break-words">{org.slug}</p>
                  </div>
                  <span
                    className={`badge ${org.status === 'suspended' ? 'badge--danger' : 'badge--success'}`}
                  >
                    {org.status === 'suspended' ? t('admin.statusSuspended') : t('admin.statusActive')}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs text-fg-secondary">
                  <span>
                    {t('admin.colBuildings')}: <strong className="num text-fg">{org.buildingCount}</strong>
                  </span>
                  <span>
                    {t('admin.colUnits')}: <strong className="num text-fg">{org.unitCount}</strong>
                  </span>
                  <span>
                    {t('admin.colLeases')}: <strong className="num text-fg">{org.activeLeaseCount}</strong>
                  </span>
                  <span>
                    {t('admin.colMembers')}: <strong className="num text-fg">{org.memberCount}</strong>
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-fg-muted">{formatDate(org.createdAt)}</span>
                  {org.status === 'suspended' ? (
                    <button
                      type="button"
                      onClick={() => openActionDialog(org, 'reactivate')}
                      className="btn btn--secondary min-h-tap"
                      data-action="reactivate"
                    >
                      <Play className="h-4 w-4" aria-hidden="true" />
                      <span>{t('admin.reactivateBtn')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openActionDialog(org, 'suspend')}
                      className="btn btn--danger-ghost min-h-tap"
                      data-action="suspend"
                    >
                      <Ban className="h-4 w-4" aria-hidden="true" />
                      <span>{t('admin.suspendBtn')}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {hasNextPage && (
            <button
              type="button"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              aria-busy={isFetchingNextPage}
              className="btn btn--secondary min-h-tap w-full"
            >
              {isFetchingNextPage && <span className="spinner" aria-hidden="true" />}
              <span>{t('admin.loadMore')}</span>
            </button>
          )}
        </div>
      )}

      {/* Suspend / Reactivate Dialog */}
      {actionTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={dialogTitleId}
        >
          <div
            className="scrim"
            onClick={() => !isMutating && setActionTarget(null)}
            aria-hidden="true"
          />
          <div className="dialog z-50">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <h2 id={dialogTitleId} className="dialog__title">
                  {actionTarget.mode === 'suspend'
                    ? t('admin.suspendTitle', { name: actionTarget.org.name })
                    : t('admin.reactivateTitle', { name: actionTarget.org.name })}
                </h2>
                <p className="text-sm text-fg-secondary">
                  {actionTarget.mode === 'suspend' ? t('admin.suspendDesc') : t('admin.reactivateDesc')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActionTarget(null)}
                disabled={isMutating}
                className="icon-btn"
                aria-label={t('actions.close')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form className="form" onSubmit={(e) => void handleConfirmAction(e)}>
              <div className="field">
                <label className="label" htmlFor={reasonId}>
                  {actionTarget.mode === 'suspend'
                    ? t('admin.reasonLabel')
                    : t('admin.reasonOptionalLabel')}
                </label>
                <textarea
                  id={reasonId}
                  className="textarea"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t('admin.reasonPlaceholder')}
                  aria-invalid={reasonError ? 'true' : undefined}
                  required={actionTarget.mode === 'suspend'}
                  autoFocus
                />
                {reasonError && (
                  <p className="field-error" role="alert">
                    <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{reasonError}</span>
                  </p>
                )}
              </div>

              <div className="dialog__actions">
                <button
                  type="button"
                  onClick={() => setActionTarget(null)}
                  disabled={isMutating}
                  className="btn btn--secondary min-h-tap"
                >
                  {t('actions.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isMutating}
                  aria-busy={isMutating}
                  className={`btn ${actionTarget.mode === 'suspend' ? 'btn--danger' : 'btn--primary'} min-h-tap`}
                  data-testid="confirm-org-action"
                >
                  {isMutating && <span className="spinner" aria-hidden="true" />}
                  <span>
                    {actionTarget.mode === 'suspend'
                      ? isMutating
                        ? t('admin.suspending')
                        : t('admin.confirmSuspend')
                      : isMutating
                        ? t('admin.reactivating')
                        : t('admin.confirmReactivate')}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
