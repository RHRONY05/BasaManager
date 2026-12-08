import { useMemo, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, CircleCheck, SendHorizontal } from 'lucide-react';
import { useLastMaintenanceUpdate, useRealtimeRoom } from '../../app/RealtimeProvider';
import {
  useAddMaintenanceComment,
  useMaintenanceRequest,
  useTransitionMaintenanceStatus,
} from '../../lib/api/maintenance';
import {
  MaintenancePhotoThumb,
  MaintenanceTimeline,
  PriorityTag,
  RequestStatusBadge,
  formatTimeDhaka,
} from '../../components/domain/RequestCard';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { useToast } from '../../components/ui/Toast';
import { formatDate } from '../../lib/format';

export default function RequestDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const { showToast } = useToast();

  useRealtimeRoom('request', id);

  const { data: detail, isPending, isPlaceholderData, isError, error, refetch } = useMaintenanceRequest(id);

  const transitionMutation = useTransitionMaintenanceStatus(id);
  const commentMutation = useAddMaintenanceComment(id);

  const [commentBody, setCommentBody] = useState('');
  const lastUpdate = useLastMaintenanceUpdate();
  const newEventIds = useMemo(() => {
    if (lastUpdate?.requestId === id && lastUpdate.eventId) {
      return new Set([lastUpdate.eventId]);
    }
    return new Set<string>();
  }, [lastUpdate, id]);

  const handleTransition = async (to: 'closed' | 'open') => {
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

  if (isPending && !detail) {
    return (
      <div data-skeleton aria-busy="true" className="space-y-6 max-w-xl min-w-0">
        <Skeleton className="h-8 w-32" />
        <div className="space-y-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-6 w-48" />
        </div>
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (isError || !detail) {
    return <ErrorState message={error?.message ?? t('status.error')} onRetry={() => void refetch()} />;
  }

  const allowedActions = isPlaceholderData ? [] : detail.allowedActions;
  const canClose = allowedActions.includes('close');
  const canReopen = allowedActions.includes('reopen');
  const canComment = allowedActions.includes('comment');
  const showResolvedBanner = detail.status === 'resolved' && (canClose || canReopen);

  return (
    <div className="space-y-6 max-w-xl min-w-0">
      <div>
        <PrefetchLink to="/t/requests" className="btn btn--ghost inline-flex">
          <ArrowLeft aria-hidden="true" />
          <span>{t('nav.requests')}</span>
        </PrefetchLink>
      </div>

      <section className="stack-sm" aria-labelledby="req-detail-title">
        <p className="eyebrow">
          {detail.unitLabel
            ? `${t('maintenance.unitMeta', { unit: detail.unitLabel })} · ${detail.buildingName}`
            : detail.buildingName}
        </p>
        <h1 className="t-title text-fg" id="req-detail-title">
          {detail.title}
        </h1>
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <RequestStatusBadge status={detail.status} />
          <span className="t-sm secondary">{t(`maintenance.category.${detail.category}`)}</span>
          <PriorityTag priority={detail.priority} />
          <span className="t-sm muted">
            {t('maintenance.openedMeta', { date: formatTimeDhaka(detail.createdAt) })}
          </span>
        </div>
      </section>

      {showResolvedBanner && (
        <div className="space-y-3" data-testid="resolved-action-banner">
          <section className="banner banner--success" aria-labelledby="resolved-banner-h">
            <CircleCheck aria-hidden="true" />
            <div className="banner__body">
              <h2 className="banner__title" id="resolved-banner-h">
                {t('maintenance.resolvedBannerTitle', {
                  date: detail.resolvedAt ? formatDate(detail.resolvedAt) : formatDate(detail.updatedAt),
                })}
              </h2>
              {detail.canReopenUntil && (
                <span>
                  {t('maintenance.resolvedBannerDesc', {
                    date: formatDate(detail.canReopenUntil),
                  })}
                </span>
              )}
            </div>
          </section>

          <div className="flex flex-col sm:flex-row gap-2">
            {canClose && (
              <button
                data-writes
                type="button"
                disabled={transitionMutation.isPending}
                aria-busy={transitionMutation.isPending}
                onClick={() => void handleTransition('closed')}
                className="btn btn--primary flex-1 sm:flex-initial"
              >
                {transitionMutation.isPending && <span className="spinner" aria-hidden="true" />}
                <span>{t('maintenance.confirmCloseRequest')}</span>
              </button>
            )}
            {canReopen && (
              <button
                data-writes
                type="button"
                disabled={transitionMutation.isPending}
                aria-busy={transitionMutation.isPending}
                onClick={() => void handleTransition('open')}
                className="btn btn--secondary flex-1 sm:flex-initial"
              >
                {transitionMutation.isPending && <span className="spinner" aria-hidden="true" />}
                <span>{t('maintenance.reopenRequest')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <section className="card" aria-labelledby="reported-h">
        <h2 className="card__title" id="reported-h">
          {t('maintenance.whatYouReported')}
        </h2>
        <p className="secondary t-sm wrap">{detail.description}</p>
        {detail.photoFileIds.length > 0 && (
          <div className="thumbs thumbs--row">
            {detail.photoFileIds.map((fileId, idx) => (
              <MaintenancePhotoThumb key={fileId} fileId={fileId} index={idx} />
            ))}
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="updates-h">
        <div className="card__head flex-wrap">
          <h2 className="card__title" id="updates-h">
            {t('maintenance.updates')}
          </h2>
          <span className="t-xs muted">{t('maintenance.liveHint')}</span>
        </div>

        {isPlaceholderData ? (
          <div data-skeleton aria-busy="true" className="space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : (
          <MaintenanceTimeline
            events={detail.events}
            photoCount={detail.photoFileIds.length}
            newEventIds={newEventIds}
          />
        )}

        {canComment && (
          <form
            className="grid gap-2 pt-2 border-t border-border-muted"
            onSubmit={(e) => void handleCommentSubmit(e)}
          >
            <label className="label" htmlFor="tenant-comment">
              {t('maintenance.addCommentLabel')}
            </label>
            <textarea
              id="tenant-comment"
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder={t('maintenance.commentPlaceholder')}
              className="textarea"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!commentBody.trim() || commentMutation.isPending}
                aria-busy={commentMutation.isPending}
                className="btn btn--secondary w-full sm:w-auto"
              >
                {commentMutation.isPending ? (
                  <span className="spinner" aria-hidden="true" />
                ) : (
                  <SendHorizontal aria-hidden="true" />
                )}
                <span>{t('maintenance.sendCommentFull')}</span>
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
