import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Megaphone, Plus, X } from 'lucide-react';
import type { NoticeDto } from '@bm/shared';
import { useAuth } from '../../app/auth/AuthContext';
import { useBuildings } from '../../lib/api/buildings';
import { useDeleteNotice, useNotices, useUpdateNotice } from '../../lib/api/notices';
import { NoticeCard } from '../../components/domain/NoticeCard';
import { NoticeComposer } from '../../components/domain/NoticeComposer';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';
import { PrefetchLink } from '../../lib/router/PrefetchLink';

export default function NoticesPage() {
  const { t } = useTranslation();
  const { role } = useAuth();
  const { showToast } = useToast();
  const canDelete = role === 'landlord';

  const listHeadingId = useId();
  const composerHeadingId = useId();
  const modalTitleId = useId();
  const deleteTitleId = useId();

  const [selectedBuildingId, setSelectedBuildingId] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeDto | null>(null);
  const [deletingNotice, setDeletingNotice] = useState<NoticeDto | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const {
    data: buildings = [],
    isPending: buildingsPending,
    isError: buildingsError,
    error: buildingsErr,
    refetch: refetchBuildings,
  } = useBuildings();

  const {
    data: noticesData,
    isPending: noticesPending,
    isFetching: noticesFetching,
    isFetchingNextPage,
    isPlaceholderData,
    isError: noticesError,
    error: noticesErr,
    hasNextPage,
    fetchNextPage,
    refetch: refetchNotices,
  } = useNotices({
    buildingId: selectedBuildingId || undefined,
  });

  const updateNotice = useUpdateNotice();
  const deleteNotice = useDeleteNotice();

  const notices = noticesData?.pages.flatMap((page) => page.data) ?? [];
  const isRefreshing = (noticesFetching && !isFetchingNextPage) || isPlaceholderData;

  const buildingUnitCounts = new Map<string, number>();
  for (const b of buildings) {
    if (typeof b.unitCount === 'number') {
      buildingUnitCounts.set(b.id, b.unitCount);
    }
  }

  useEffect(() => {
    if (!highlightedId) return;
    const timer = setTimeout(() => setHighlightedId(null), 1500);
    return () => clearTimeout(timer);
  }, [highlightedId]);

  useEffect(() => {
    if (!createOpen && !editingNotice && !deletingNotice) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deletingNotice && !deleteNotice.isPending) setDeletingNotice(null);
      else if (editingNotice) setEditingNotice(null);
      else if (createOpen) setCreateOpen(false);
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [createOpen, editingNotice, deletingNotice, deleteNotice.isPending]);

  const handleTogglePin = async (notice: NoticeDto) => {
    try {
      await updateNotice.mutateAsync({
        id: notice.id,
        data: { pinned: !notice.pinned },
      });
      setHighlightedId(notice.id);
      showToast(notice.pinned ? t('notices.unpinnedToast') : t('notices.pinnedToast'), 'success');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('status.error');
      showToast(msg, 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingNotice) return;
    setDeleteError(null);
    try {
      await deleteNotice.mutateAsync(deletingNotice.id);
      showToast(t('notices.deletedToast'), 'success');
      setDeletingNotice(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('status.error');
      setDeleteError(msg);
    }
  };

  if (buildingsError) {
    return (
      <div className="space-y-6 max-w-5xl min-w-0">
        <h1 className="text-2xl sm:text-3xl font-bold text-fg break-words">{t('notices.title')}</h1>
        <ErrorState
          message={buildingsErr?.message ?? t('status.error')}
          onRetry={() => void refetchBuildings()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl min-w-0">
      <section className="space-y-1 min-w-0">
        <h1 className="text-2xl sm:text-3xl font-bold text-fg break-words">{t('notices.title')}</h1>
        <p className="text-sm text-fg-secondary break-words">{t('notices.subtitle')}</p>
      </section>

      {!buildingsPending && buildings.length === 0 ? (
        <div className="card">
          <EmptyState
            title={t('notices.noBuildingsTitle')}
            description={
              role === 'caretaker' ? t('notices.noAssignedBuildingsDesc') : t('notices.noBuildingsDesc')
            }
            action={
              role === 'landlord' ? (
                <PrefetchLink to="/l/buildings" className="btn btn--primary" data-button>
                  {t('nav.buildings')}
                </PrefetchLink>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <div className="lg:hidden">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              disabled={buildingsPending || buildings.length === 0}
              className="btn btn--primary btn--block"
              data-testid="new-notice-mobile-btn"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('notices.newNotice')}</span>
            </button>
          </div>

          <div className="notices-layout">
            {/* Notices List Column */}
            <section className="space-y-4 min-w-0" aria-labelledby={listHeadingId}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
                <h2 id={listHeadingId} className="text-lg font-bold text-fg">
                  {t('notices.postedHeading')}
                </h2>

                {buildings.length > 0 && (
                  <div
                    className="chips"
                    role="group"
                    aria-label={t('notices.buildingFilterLabel')}
                    data-scroll-x
                  >
                    <button
                      type="button"
                      aria-pressed={selectedBuildingId === ''}
                      onClick={() => setSelectedBuildingId('')}
                      className="chip chip--tap"
                    >
                      {t('notices.allBuildings')}
                    </button>
                    {buildings.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        aria-pressed={selectedBuildingId === b.id}
                        onClick={() => setSelectedBuildingId(b.id)}
                        className="chip chip--tap"
                      >
                        {b.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {noticesPending ? (
                <div data-skeleton aria-busy="true" className="space-y-3">
                  <Skeleton className="h-32 w-full rounded-lg" />
                  <Skeleton className="h-28 w-full rounded-lg" />
                  <Skeleton className="h-28 w-full rounded-lg" />
                </div>
              ) : noticesError ? (
                <ErrorState
                  message={noticesErr?.message ?? t('status.error')}
                  onRetry={() => void refetchNotices()}
                />
              ) : notices.length === 0 ? (
                <div className="card">
                  <EmptyState
                    title={t('notices.emptyTitle')}
                    description={t('notices.emptyDesc')}
                    action={
                      buildings.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => setCreateOpen(true)}
                          className="btn btn--primary lg:hidden"
                        >
                          <Megaphone className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>{t('notices.newNotice')}</span>
                        </button>
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <div
                  className={`space-y-3 ${isRefreshing ? 'opacity-60 transition-opacity' : ''}`}
                  aria-busy={isRefreshing ? 'true' : undefined}
                >
                  {notices.map((notice) => (
                    <NoticeCard
                      key={notice.id}
                      notice={notice}
                      unitCount={buildingUnitCounts.get(notice.buildingId)}
                      canEdit
                      canDelete={canDelete}
                      onEdit={(item) => setEditingNotice(item)}
                      onTogglePin={(item) => void handleTogglePin(item)}
                      onDelete={(item) => {
                        setDeleteError(null);
                        setDeletingNotice(item);
                      }}
                      isUpdating={updateNotice.isPending}
                      isHighlighted={highlightedId === notice.id}
                    />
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
            </section>

            {/* Desktop Composer Column */}
            <section className="card notices-composer hidden lg:grid" aria-labelledby={composerHeadingId}>
              <h2 className="card__title" id={composerHeadingId}>
                {t('notices.newNotice')}
              </h2>
              <NoticeComposer
                key={`desktop-${selectedBuildingId || buildings[0]?.id || 'none'}`}
                buildings={buildings}
                defaultBuildingId={selectedBuildingId || undefined}
                onSuccess={(created) => setHighlightedId(created.id)}
              />
            </section>
          </div>
        </>
      )}

      {/* Mobile Create Dialog */}
      {createOpen && (
        <div className="dialog-layer">
          <div className="scrim" onClick={() => setCreateOpen(false)} aria-hidden="true" />
          <div role="dialog" aria-modal="true" aria-labelledby={modalTitleId} className="dialog">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-muted">
              <h2 id={modalTitleId} className="dialog__title">
                {t('notices.newNotice')}
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label={t('actions.close')}
                className="icon-btn"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <NoticeComposer
              buildings={buildings}
              defaultBuildingId={selectedBuildingId || undefined}
              onSuccess={(created) => {
                setHighlightedId(created.id);
                setCreateOpen(false);
              }}
              onCancel={() => setCreateOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Edit Notice Dialog */}
      {editingNotice && (
        <div className="dialog-layer">
          <div className="scrim" onClick={() => setEditingNotice(null)} aria-hidden="true" />
          <div role="dialog" aria-modal="true" aria-labelledby={modalTitleId} className="dialog">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-muted">
              <h2 id={modalTitleId} className="dialog__title">
                {t('notices.editNotice')}
              </h2>
              <button
                type="button"
                onClick={() => setEditingNotice(null)}
                aria-label={t('actions.close')}
                className="icon-btn"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <NoticeComposer
              key={editingNotice.id}
              buildings={buildings}
              notice={editingNotice}
              onSuccess={(updated) => {
                setHighlightedId(updated.id);
                setEditingNotice(null);
              }}
              onCancel={() => setEditingNotice(null)}
            />
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog (Landlord Only) */}
      {canDelete && deletingNotice && (
        <div className="dialog-layer">
          <div
            className="scrim"
            onClick={() => {
              if (!deleteNotice.isPending) setDeletingNotice(null);
            }}
            aria-hidden="true"
          />
          <div role="dialog" aria-modal="true" aria-labelledby={deleteTitleId} className="dialog">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-muted">
              <h2 id={deleteTitleId} className="dialog__title text-danger-text">
                {t('notices.deleteConfirmTitle', { title: deletingNotice.title })}
              </h2>
              <button
                type="button"
                onClick={() => setDeletingNotice(null)}
                disabled={deleteNotice.isPending}
                aria-label={t('actions.close')}
                className="icon-btn"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm text-fg-secondary">{t('notices.deleteConfirmDesc')}</p>

            {deleteError && (
              <div role="alert" className="banner banner--danger">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="banner__body">
                  <span>{deleteError}</span>
                </div>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-3 border-t border-border-muted">
              <button
                type="button"
                onClick={() => setDeletingNotice(null)}
                disabled={deleteNotice.isPending}
                className="btn btn--secondary w-full sm:w-auto"
              >
                {t('actions.cancel')}
              </button>
              <button
                data-writes
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleteNotice.isPending}
                aria-busy={deleteNotice.isPending}
                className="btn btn--danger w-full sm:w-auto"
              >
                {deleteNotice.isPending && <span className="spinner" aria-hidden="true" />}
                <span>{deleteNotice.isPending ? t('notices.deleting') : t('notices.deleteConfirmBtn')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
