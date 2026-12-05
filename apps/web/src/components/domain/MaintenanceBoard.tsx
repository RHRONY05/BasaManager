import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MaintenanceRequestResponse, MaintenanceStatus } from '@bm/shared';
import { RequestCard } from './RequestCard';

const BOARD_STATUSES: readonly MaintenanceStatus[] = [
  'open',
  'assigned',
  'in_progress',
  'resolved',
  'closed',
];

const INITIAL_CLOSED_VISIBLE = 5;

export interface MaintenanceBoardProps {
  requests: MaintenanceRequestResponse[];
  selectedId: string | null;
  highlightedId?: string | null;
  onSelect: (id: string) => void;
  hasMoreClosed?: boolean;
  isLoadingMoreClosed?: boolean;
  onLoadMoreClosed?: () => void;
  closedError?: boolean;
  onRetryClosed?: () => void;
}

export function MaintenanceBoard({
  requests,
  selectedId,
  highlightedId,
  onSelect,
  hasMoreClosed = false,
  isLoadingMoreClosed = false,
  onLoadMoreClosed,
  closedError = false,
  onRetryClosed,
}: MaintenanceBoardProps) {
  const { t } = useTranslation();
  const [showAllClosed, setShowAllClosed] = useState(false);

  const grouped = BOARD_STATUSES.reduce<Record<MaintenanceStatus, MaintenanceRequestResponse[]>>(
    (acc, status) => {
      const items = requests.filter((r) => r.status === status);
      if (status !== 'closed') {
        items.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      } else {
        items.sort(
          (a, b) =>
            new Date(b.closedAt ?? b.updatedAt).getTime() - new Date(a.closedAt ?? a.updatedAt).getTime(),
        );
      }
      acc[status] = items;
      return acc;
    },
    { open: [], assigned: [], in_progress: [], resolved: [], closed: [] },
  );

  return (
    <div className="board" aria-label={t('maintenance.boardAriaLabel')}>
      {BOARD_STATUSES.map((status) => {
        const colItems = grouped[status];
        const visibleItems =
          status === 'closed' && !showAllClosed ? colItems.slice(0, INITIAL_CLOSED_VISIBLE) : colItems;
        const hiddenCount = colItems.length - visibleItems.length;

        return (
          <section
            key={status}
            className="board__col"
            aria-labelledby={`col-${status}`}
            data-testid={`board-col-${status}`}
          >
            <div className="board__head">
              <h2 className="t-strong text-sm text-fg" id={`col-${status}`}>
                {t(`maintenance.status.${status}`)}
              </h2>
              <span className="tab__count">{colItems.length}</span>
            </div>

            {visibleItems.map((req) => (
              <RequestCard
                key={req.id}
                request={req}
                variant="board"
                selected={selectedId === req.id}
                highlighted={highlightedId === req.id}
                onSelect={onSelect}
              />
            ))}

            {status === 'closed' && closedError && (
              <div role="alert" className="secondary t-sm space-y-2">
                <p>{t('maintenance.closedLoadError')}</p>
                <button type="button" onClick={onRetryClosed} className="btn btn--ghost btn--sm">
                  <span>{t('actions.retry')}</span>
                </button>
              </div>
            )}

            {status === 'closed' && (hiddenCount > 0 || hasMoreClosed) && (
              <button
                type="button"
                disabled={isLoadingMoreClosed}
                aria-busy={isLoadingMoreClosed}
                onClick={() => {
                  setShowAllClosed(true);
                  if (hiddenCount === 0 && hasMoreClosed) {
                    onLoadMoreClosed?.();
                  }
                }}
                className="btn btn--ghost btn--sm"
              >
                {isLoadingMoreClosed && <span className="spinner" aria-hidden="true" />}
                <span>
                  {hiddenCount > 0
                    ? t('maintenance.showMoreCount', { count: hiddenCount })
                    : t('maintenance.showMore')}
                </span>
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
