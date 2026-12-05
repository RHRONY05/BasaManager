import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Ellipsis, Pencil, Pin, Trash2 } from 'lucide-react';
import type { NoticeDto } from '@bm/shared';
import { formatDate } from '../../lib/format';

export interface NoticeCardProps {
  notice: NoticeDto;
  unitCount?: number;
  canEdit?: boolean;
  canDelete?: boolean;
  onEdit?: (notice: NoticeDto) => void;
  onTogglePin?: (notice: NoticeDto) => void;
  onDelete?: (notice: NoticeDto) => void;
  isUpdating?: boolean;
  isHighlighted?: boolean;
  headingLevel?: 'h2' | 'h3';
  compact?: boolean;
}

export function NoticeCard({
  notice,
  unitCount,
  canEdit = false,
  canDelete = false,
  onEdit,
  onTogglePin,
  onDelete,
  isUpdating = false,
  isHighlighted = false,
  headingLevel = 'h3',
  compact = false,
}: NoticeCardProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const hasActions = canEdit || canDelete;
  const Heading = headingLevel;

  useEffect(() => {
    if (!menuOpen) return;

    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  return (
    <article
      className={`notice ${notice.pinned ? 'notice--pinned' : ''} ${isHighlighted ? 'is-changed' : ''}`}
      data-testid={`notice-card-${notice.id}`}
    >
      <div className="notice__head">
        <Heading className="notice__title text-base text-fg">{notice.title}</Heading>
        {(notice.pinned || hasActions) && (
          <div className="notice__actions">
            {notice.pinned && (
              <span className="pin hidden sm:inline-flex">
                <Pin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('notices.pinned')}</span>
              </span>
            )}
            {hasActions && (
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-label={t('notices.moreActions', { title: notice.title })}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  className="icon-btn"
                  data-testid={`notice-actions-${notice.id}`}
                >
                  <Ellipsis className="h-5 w-5" aria-hidden="true" />
                </button>
                {menuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-1 z-30 min-w-44 rounded-md border border-border bg-surface shadow-lg p-1 grid gap-1"
                  >
                    {canEdit && onEdit && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onEdit(notice);
                        }}
                        className="btn btn--ghost w-full justify-start px-3 text-sm font-medium"
                      >
                        <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{t('actions.edit')}</span>
                      </button>
                    )}
                    {canEdit && onTogglePin && (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={isUpdating}
                        onClick={() => {
                          setMenuOpen(false);
                          onTogglePin(notice);
                        }}
                        className="btn btn--ghost w-full justify-start px-3 text-sm font-medium"
                      >
                        <Pin className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{notice.pinned ? t('notices.unpin') : t('notices.pinToTop')}</span>
                      </button>
                    )}
                    {canDelete && onDelete && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onDelete(notice);
                        }}
                        className="btn btn--danger-ghost w-full justify-start px-3 text-sm font-medium border-0"
                      >
                        <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{t('actions.delete')}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {notice.pinned && (
        <span className="pin sm:hidden">
          <Pin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('notices.pinned')}</span>
        </span>
      )}

      <p className={`notice__body whitespace-pre-line ${compact ? 'text-sm' : 'text-sm sm:text-base'}`}>
        {notice.body}
      </p>

      <div className="notice__meta">
        <span>
          {notice.buildingName}
          {!compact && unitCount != null ? ` · ${t('notices.flatsCount', { count: unitCount })}` : ''}
        </span>
        <span>
          {t('notices.postedBy', {
            date: formatDate(notice.createdAt),
            name: notice.createdBy.fullName,
          })}
        </span>
        {!compact && (
          <span>
            {notice.expiresAt
              ? t('notices.untilDate', { date: formatDate(notice.expiresAt) })
              : t('notices.noEndDate')}
          </span>
        )}
      </div>
    </article>
  );
}
