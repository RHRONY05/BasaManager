import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Archive, ArrowLeft, ChevronDown, CircleCheck, SendHorizontal, Wrench, X } from 'lucide-react';
import type {
  MaintenanceDetailResponse,
  MaintenancePriority,
  MaintenanceRequestResponse,
  MaintenanceStatus,
} from '@bm/shared';
import { useAuth } from '../../app/auth/AuthContext';
import { useLastMaintenanceUpdate, useRealtimeRoom, useRealtimeRooms } from '../../app/RealtimeProvider';
import { useBuildings } from '../../lib/api/buildings';
import {
  useAddMaintenanceComment,
  useAssignMaintenance,
  useLandlordCaretakers,
  useMaintenanceRequest,
  useMaintenanceRequests,
  useTransitionMaintenanceStatus,
} from '../../lib/api/maintenance';
import { MaintenanceBoard } from '../../components/domain/MaintenanceBoard';
import {
  AgeTag,
  MaintenancePhotoThumb,
  MaintenanceTimeline,
  PriorityTag,
  RequestCard,
  RequestStatusBadge,
} from '../../components/domain/RequestCard';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';

type MobileStatusFilter = 'active' | MaintenanceStatus;

const MOBILE_CHIPS: readonly MobileStatusFilter[] = [
  'active',
  'open',
  'assigned',
  'in_progress',
  'resolved',
  'closed',
];

function MaintenanceDrawer({
  requestId,
  isLandlord,
  caretakers,
  onClose,
}: {
  requestId: string;
  isLandlord: boolean;
  caretakers: Array<{ id: string; fullName: string; buildingIds: string[] }>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { memberships, activeOrg } = useAuth();

  const currentOrgMembership = useMemo(
    () =>
      (activeOrg ? (memberships.find((m) => m.orgId === activeOrg.orgId) ?? activeOrg) : memberships[0]) ??
      null,
    [activeOrg, memberships],
  );
  const ownMembershipId = currentOrgMembership?.membershipId ?? null;

  useRealtimeRoom('request', requestId);

  const {
    data: detail,
    isPending,
    isPlaceholderData,
    isError,
    error,
    refetch,
  } = useMaintenanceRequest(requestId);

  const assignMutation = useAssignMaintenance(requestId);
  const transitionMutation = useTransitionMaintenanceStatus(requestId);
  const commentMutation = useAddMaintenanceComment(requestId);

  const [selectedAssigneeId, setSelectedAssigneeId] = useState<string>('');
  const [commentBody, setCommentBody] = useState('');
  const lastUpdate = useLastMaintenanceUpdate();
  const newEventIds = useMemo(() => {
    if (lastUpdate?.requestId === requestId && lastUpdate.eventId) {
      return new Set([lastUpdate.eventId]);
    }
    return new Set<string>();
  }, [lastUpdate, requestId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const buildingCaretakers = useMemo(() => {
    if (!detail) return [];
    return caretakers.filter((c) => c.buildingIds.includes(detail.buildingId));
  }, [caretakers, detail]);

  const effectiveAssigneeId =
    selectedAssigneeId || detail?.assignee?.membershipId || buildingCaretakers[0]?.id || '';

  const allowedActions = isPlaceholderData ? [] : (detail?.allowedActions ?? []);

  const handleAssignMembership = async (membershipId: string) => {
    if (!membershipId) return;
    try {
      await assignMutation.mutateAsync({ membershipId });
      showToast(t('maintenance.assignedToast'), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('status.error'), 'error');
    }
  };

  const handleTransition = async (to: 'in_progress' | 'resolved' | 'closed') => {
    try {
      await transitionMutation.mutateAsync({ to });
      showToast(t('maintenance.statusUpdated', { status: t(`maintenance.status.${to}`) }), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('status.error'), 'error');
    }
  };

  const handleCommentSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = commentBody.trim();
    if (!trimmed) return;
    setCommentBody('');
    try {
      await commentMutation.mutateAsync({ body: trimmed });
    } catch (err) {
      setCommentBody(trimmed);
      showToast(err instanceof Error ? err.message : t('status.error'), 'error');
    }
  };

  const renderDrawerBody = (d: MaintenanceDetailResponse) => {
    const canStart = allowedActions.includes('start');
    const canResolve = allowedActions.includes('resolve');
    const canClose = allowedActions.includes('close');
    const canAssignDropdown = allowedActions.includes('assign') && isLandlord;
    const canAssignToMe =
      !isLandlord &&
      allowedActions.includes('assign') &&
      Boolean(ownMembershipId) &&
      d.assignee?.membershipId !== ownMembershipId;
    const canAssign = canAssignDropdown || canAssignToMe;
    const canComment = allowedActions.includes('comment');
    const hasStatusButtons = canStart || canResolve || canClose;

    return (
      <>
        <header className="drawer__head">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('actions.back')}
            className="icon-btn md:hidden"
          >
            <ArrowLeft aria-hidden="true" />
          </button>
          <div className="stack-sm grow">
            <p className="eyebrow">
              {d.unitLabel ? `${d.buildingName} ${d.unitLabel}` : d.buildingName} ·{' '}
              {t(`maintenance.category.${d.category}`)}
            </p>
            <h2 className="t-section text-fg" id="drawer-request-title">
              {d.title}
            </h2>
            <div className="row flex-wrap">
              <RequestStatusBadge status={d.status} />
              <PriorityTag priority={d.priority} />
              <AgeTag
                createdAt={d.createdAt}
                resolvedAt={d.resolvedAt}
                closedAt={d.closedAt}
                updatedAt={d.updatedAt}
                status={d.status}
                long
              />
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('maintenance.closeDrawer')}
            className="icon-btn hidden md:inline-grid"
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <div className="drawer__body">
          {(hasStatusButtons || canAssign) && (
            <section className="stack-sm" aria-label={t('maintenance.moveTo')}>
              {hasStatusButtons && (
                <>
                  <span className="label">{t('maintenance.moveTo')}</span>
                  <div className="flex flex-wrap gap-2">
                    {canStart && (
                      <button
                        data-writes
                        type="button"
                        disabled={transitionMutation.isPending}
                        aria-busy={transitionMutation.isPending}
                        onClick={() => void handleTransition('in_progress')}
                        className="btn btn--primary"
                      >
                        {transitionMutation.isPending ? (
                          <span className="spinner" aria-hidden="true" />
                        ) : (
                          <Wrench aria-hidden="true" />
                        )}
                        <span>{t('maintenance.startWork')}</span>
                      </button>
                    )}
                    {canResolve && (
                      <button
                        data-writes
                        type="button"
                        disabled={transitionMutation.isPending}
                        aria-busy={transitionMutation.isPending}
                        onClick={() => void handleTransition('resolved')}
                        className={`btn ${canStart ? 'btn--secondary' : 'btn--primary'}`}
                      >
                        {transitionMutation.isPending ? (
                          <span className="spinner" aria-hidden="true" />
                        ) : (
                          <CircleCheck aria-hidden="true" />
                        )}
                        <span>{t('maintenance.markResolved')}</span>
                      </button>
                    )}
                    {canClose && (
                      <button
                        data-writes
                        type="button"
                        disabled={transitionMutation.isPending}
                        aria-busy={transitionMutation.isPending}
                        onClick={() => void handleTransition('closed')}
                        className="btn btn--secondary"
                      >
                        {transitionMutation.isPending ? (
                          <span className="spinner" aria-hidden="true" />
                        ) : (
                          <Archive aria-hidden="true" />
                        )}
                        <span>{t('maintenance.closeRequest')}</span>
                      </button>
                    )}
                  </div>
                </>
              )}

              {canAssignDropdown && (
                <div className="stack-sm">
                  {buildingCaretakers.length > 0 ? (
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-end">
                      <div className="field">
                        <label className="label" htmlFor="assign-caretaker">
                          {t('maintenance.assignedTo')}
                        </label>
                        <div className="select-wrap">
                          <select
                            id="assign-caretaker"
                            value={effectiveAssigneeId}
                            onChange={(e) => setSelectedAssigneeId(e.target.value)}
                            className="select"
                          >
                            {buildingCaretakers.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.fullName}
                              </option>
                            ))}
                          </select>
                          <ChevronDown aria-hidden="true" />
                        </div>
                      </div>
                      <button
                        data-writes
                        type="button"
                        disabled={!effectiveAssigneeId || assignMutation.isPending}
                        aria-busy={assignMutation.isPending}
                        onClick={() => void handleAssignMembership(effectiveAssigneeId)}
                        className="btn btn--secondary shrink-0"
                      >
                        {assignMutation.isPending && <span className="spinner" aria-hidden="true" />}
                        <span>{t('maintenance.assignBtn')}</span>
                      </button>
                    </div>
                  ) : (
                    <p className="hint">{t('maintenance.noCaretakersForBuilding')}</p>
                  )}
                </div>
              )}

              {canAssignToMe && ownMembershipId && (
                <div>
                  <button
                    data-writes
                    type="button"
                    disabled={assignMutation.isPending}
                    aria-busy={assignMutation.isPending}
                    onClick={() => void handleAssignMembership(ownMembershipId)}
                    className="btn btn--secondary"
                  >
                    {assignMutation.isPending && <span className="spinner" aria-hidden="true" />}
                    <span>{t('maintenance.assignToMe')}</span>
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="stack-sm" aria-labelledby="drawer-desc-h">
            <h3 className="t-strong text-sm text-fg" id="drawer-desc-h">
              {t('maintenance.fromTenant', { name: d.createdBy.fullName })}
            </h3>
            <p className="secondary t-sm wrap">{d.description}</p>
            {d.photoFileIds.length > 0 && (
              <div className="thumbs thumbs--row">
                {d.photoFileIds.map((fileId, idx) => (
                  <MaintenancePhotoThumb key={fileId} fileId={fileId} index={idx} />
                ))}
              </div>
            )}
          </section>

          <section className="stack" aria-labelledby="drawer-tl-h">
            <h3 className="t-strong text-sm text-fg" id="drawer-tl-h">
              {t('maintenance.timeline')}
            </h3>
            {isPlaceholderData ? (
              <div data-skeleton aria-busy="true" className="space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              <MaintenanceTimeline
                events={d.events}
                photoCount={d.photoFileIds.length}
                newEventIds={newEventIds}
              />
            )}
          </section>
        </div>

        {canComment && (
          <form className="drawer__foot" onSubmit={(e) => void handleCommentSubmit(e)}>
            <textarea
              id="drawer-comment"
              aria-label={t('maintenance.commentLabel')}
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder={t('maintenance.commentPlaceholder')}
              className="textarea grow min-w-0"
              rows={2}
            />
            <button
              type="submit"
              disabled={!commentBody.trim() || commentMutation.isPending}
              aria-busy={commentMutation.isPending}
              className="btn btn--primary self-end shrink-0"
            >
              {commentMutation.isPending ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <SendHorizontal aria-hidden="true" />
              )}
              <span>{t('maintenance.sendComment')}</span>
            </button>
          </form>
        )}
      </>
    );
  };

  return (
    <div className="drawer-layer" role="dialog" aria-modal="true" aria-labelledby="drawer-request-title">
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <aside className="drawer">
        {isPending && !detail ? (
          <>
            <header className="drawer__head">
              <div data-skeleton aria-busy="true" className="stack-sm grow">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-7 w-64" />
                <Skeleton className="h-6 w-48" />
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={t('maintenance.closeDrawer')}
                className="icon-btn"
              >
                <X aria-hidden="true" />
              </button>
            </header>
            <div data-skeleton aria-busy="true" className="drawer__body">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          </>
        ) : isError || !detail ? (
          <>
            <header className="drawer__head">
              <h2 className="t-section grow" id="drawer-request-title">
                {t('maintenance.requestLabel')}
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label={t('maintenance.closeDrawer')}
                className="icon-btn"
              >
                <X aria-hidden="true" />
              </button>
            </header>
            <div className="drawer__body">
              <ErrorState message={error?.message} onRetry={() => void refetch()} />
            </div>
          </>
        ) : (
          renderDrawerBody(detail)
        )}
      </aside>
    </div>
  );
}

export default function MaintenancePage() {
  const { t } = useTranslation();
  const { role } = useAuth();
  const isLandlord = role === 'landlord';
  const [searchParams, setSearchParams] = useSearchParams();

  const selectedRequestId = searchParams.get('request');
  const setSelectedRequestId = (id: string | null) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('request', id);
        else next.delete('request');
        return next;
      },
      { replace: true },
    );
  };

  const [buildingId, setBuildingId] = useState('');
  const [priority, setPriority] = useState<'' | MaintenancePriority>('');
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const [mobileStatus, setMobileStatus] = useState<MobileStatusFilter>('active');

  const { data: buildings = [] } = useBuildings();
  const { data: orgMembers = [] } = useLandlordCaretakers(isLandlord);

  const caretakers = useMemo(
    () =>
      orgMembers
        .filter((m) => m.role === 'caretaker' && m.status === 'active')
        .map((m) => ({
          id: m.id,
          fullName: m.user.fullName,
          buildingIds: m.buildingIds ?? [],
        })),
    [orgMembers],
  );

  const roomsToJoin = useMemo(() => {
    if (buildingId) {
      return [{ type: 'building' as const, id: buildingId }];
    }
    return buildings.map((b) => ({ type: 'building' as const, id: b.id }));
  }, [buildingId, buildings]);

  useRealtimeRooms(roomsToJoin);

  const lastUpdate = useLastMaintenanceUpdate();
  const highlightedId = lastUpdate?.requestId ?? null;

  const sharedFilters = useMemo(
    () => ({
      buildingId: buildingId || undefined,
      priority: priority || undefined,
      assignedToMe: !isLandlord && assigneeFilter === 'me' ? true : undefined,
    }),
    [buildingId, priority, isLandlord, assigneeFilter],
  );

  const activeQuery = useMaintenanceRequests({
    ...sharedFilters,
    active: true,
    limit: 100,
  });

  const closedQuery = useMaintenanceRequests({
    ...sharedFilters,
    status: 'closed',
    limit: 5,
  });

  const activeRequests = useMemo(
    () => activeQuery.data?.pages.flatMap((p) => p.data) ?? [],
    [activeQuery.data],
  );
  const closedRequests = useMemo(
    () => closedQuery.data?.pages.flatMap((p) => p.data) ?? [],
    [closedQuery.data],
  );

  const filterByAssignee = (list: MaintenanceRequestResponse[]) => {
    if (!isLandlord || !assigneeFilter) return list;
    if (assigneeFilter === 'unassigned') {
      return list.filter((r) => !r.assignee);
    }
    return list.filter((r) => r.assignee?.membershipId === assigneeFilter);
  };

  const filteredRequests = useMemo(() => {
    const byId = new Map<string, MaintenanceRequestResponse>();
    for (const r of filterByAssignee(activeRequests)) {
      byId.set(r.id, r);
    }
    for (const r of filterByAssignee(closedRequests)) {
      if (!byId.has(r.id)) {
        byId.set(r.id, r);
      }
    }
    return Array.from(byId.values());
  }, [activeRequests, closedRequests, isLandlord, assigneeFilter]);

  const isPending = activeQuery.isPending;
  const isFetching = activeQuery.isFetching || closedQuery.isFetching;
  const isError = activeQuery.isError;
  const error = activeQuery.error;
  const closedFailed = closedQuery.isError && !activeQuery.isError;
  const hasNextPage = mobileStatus === 'closed' ? closedQuery.hasNextPage : activeQuery.hasNextPage;
  const isFetchingNextPage =
    mobileStatus === 'closed' ? closedQuery.isFetchingNextPage : activeQuery.isFetchingNextPage;
  const fetchNextPage = mobileStatus === 'closed' ? closedQuery.fetchNextPage : activeQuery.fetchNextPage;
  const refetch = async () => {
    await Promise.all([activeQuery.refetch(), closedQuery.refetch()]);
  };

  const mobileCounts = useMemo(() => {
    const counts: Record<MobileStatusFilter, number> = {
      active: 0,
      open: 0,
      assigned: 0,
      in_progress: 0,
      resolved: 0,
      closed: 0,
    };
    for (const r of filteredRequests) {
      counts[r.status] += 1;
      if (r.status === 'open' || r.status === 'assigned' || r.status === 'in_progress') {
        counts.active += 1;
      }
    }
    return counts;
  }, [filteredRequests]);

  const mobileRequests = useMemo(() => {
    const list =
      mobileStatus === 'active'
        ? filteredRequests.filter(
            (r) => r.status === 'open' || r.status === 'assigned' || r.status === 'in_progress',
          )
        : filteredRequests.filter((r) => r.status === mobileStatus);
    return [...list].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [filteredRequests, mobileStatus]);

  const openCount = mobileCounts.open + mobileCounts.assigned + mobileCounts.in_progress;

  return (
    <>
      <div className={`${selectedRequestId ? 'hidden md:block ' : ''}space-y-6 max-w-6xl min-w-0`}>
        <section className="page-head">
          <div className="page-head__text">
            <h1 className="t-title text-fg">{t('headings.maintenance')}</h1>
            <p className="secondary t-sm">
              {t('maintenance.subtitle', {
                count: openCount,
                buildingsLabel: t('maintenance.buildingCount', { count: buildings.length }),
              })}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
            <div className="select-wrap flex-1 sm:flex-initial sm:w-48 min-w-0">
              <select
                value={buildingId}
                onChange={(e) => setBuildingId(e.target.value)}
                aria-label={t('maintenance.filterBuilding')}
                className="select"
              >
                <option value="">{t('maintenance.allBuildings')}</option>
                {buildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <ChevronDown aria-hidden="true" />
            </div>

            <div className="select-wrap flex-1 sm:flex-initial sm:w-40 min-w-0">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as '' | MaintenancePriority)}
                aria-label={t('maintenance.filterPriority')}
                className="select"
              >
                <option value="">{t('maintenance.anyPriority')}</option>
                <option value="urgent">{t('maintenance.priority.urgent')}</option>
                <option value="normal">{t('maintenance.priority.normal')}</option>
                <option value="low">{t('maintenance.priority.low')}</option>
              </select>
              <ChevronDown aria-hidden="true" />
            </div>

            <div className="select-wrap flex-1 sm:flex-initial sm:w-44 min-w-0">
              <select
                value={assigneeFilter}
                onChange={(e) => setAssigneeFilter(e.target.value)}
                aria-label={t('maintenance.filterAssignee')}
                className="select"
              >
                <option value="">{t('maintenance.anyone')}</option>
                {isLandlord ? (
                  <>
                    <option value="unassigned">{t('maintenance.unassigned')}</option>
                    {caretakers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.fullName}
                      </option>
                    ))}
                  </>
                ) : (
                  <option value="me">{t('maintenance.assignedToMe')}</option>
                )}
              </select>
              <ChevronDown aria-hidden="true" />
            </div>
          </div>
        </section>

        {isPending && !activeQuery.data ? (
          <div data-skeleton aria-busy="true" className="space-y-4">
            <div className="hidden md:grid grid-cols-2 xl:grid-cols-5 gap-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="board__col">
                  <Skeleton className="h-6 w-24" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ))}
            </div>
            <div className="md:hidden list">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          </div>
        ) : isError ? (
          <ErrorState message={error?.message} onRetry={() => void refetch()} />
        ) : filteredRequests.length === 0 && !closedFailed ? (
          <EmptyState title={t('maintenance.emptyTitle')} description={t('maintenance.emptyStaffDesc')} />
        ) : (
          <div className={`space-y-4${isFetching ? ' is-refreshing' : ''}`} aria-busy={isFetching}>
            {/* Mobile: status chips + list */}
            <div className="md:hidden space-y-4">
              <div className="chips" role="group" aria-label={t('maintenance.filterStatus')} data-scroll-x>
                {MOBILE_CHIPS.map((chip) => {
                  const label =
                    chip === 'active' ? t('maintenance.filterActive') : t(`maintenance.status.${chip}`);
                  return (
                    <button
                      key={chip}
                      type="button"
                      aria-pressed={mobileStatus === chip}
                      onClick={() => setMobileStatus(chip)}
                      className="chip chip--tap"
                    >
                      <span>{label}</span>
                      <span className="num">
                        {chip === 'closed' && closedFailed ? '–' : mobileCounts[chip]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {mobileStatus === 'closed' && closedFailed ? (
                <ErrorState
                  message={t('maintenance.closedLoadError')}
                  onRetry={() => void closedQuery.refetch()}
                />
              ) : mobileRequests.length === 0 ? (
                <EmptyState
                  title={t('maintenance.emptyTitle')}
                  description={t('maintenance.emptyStaffDesc')}
                />
              ) : (
                <div className="list" aria-label={t('maintenance.listAriaLabel')}>
                  {mobileRequests.map((req) => (
                    <RequestCard
                      key={req.id}
                      request={req}
                      variant="row"
                      selected={selectedRequestId === req.id}
                      highlighted={highlightedId === req.id}
                      onSelect={(id) => setSelectedRequestId(id)}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Desktop: 5-column Kanban board */}
            <div className="hidden md:block">
              <MaintenanceBoard
                requests={filteredRequests}
                selectedId={selectedRequestId}
                highlightedId={highlightedId}
                onSelect={(id) => setSelectedRequestId(id)}
                hasMoreClosed={Boolean(closedQuery.hasNextPage)}
                isLoadingMoreClosed={closedQuery.isFetchingNextPage}
                onLoadMoreClosed={() => void closedQuery.fetchNextPage()}
                closedError={closedFailed}
                onRetryClosed={() => void closedQuery.refetch()}
              />
            </div>

            {hasNextPage && (
              <div className={mobileStatus === 'closed' ? 'md:hidden' : undefined}>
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
              </div>
            )}
            {activeQuery.hasNextPage && mobileStatus === 'closed' && (
              <div className="hidden md:block">
                <button
                  type="button"
                  onClick={() => void activeQuery.fetchNextPage()}
                  disabled={activeQuery.isFetchingNextPage}
                  aria-busy={activeQuery.isFetchingNextPage}
                  className="btn btn--secondary btn--block"
                >
                  {activeQuery.isFetchingNextPage && <span className="spinner" aria-hidden="true" />}
                  <span>{t('maintenance.loadMore')}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {selectedRequestId && (
        <MaintenanceDrawer
          key={selectedRequestId}
          requestId={selectedRequestId}
          isLandlord={isLandlord}
          caretakers={caretakers}
          onClose={() => setSelectedRequestId(null)}
        />
      )}
    </>
  );
}
