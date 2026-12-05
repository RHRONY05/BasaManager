import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Check, X } from 'lucide-react';
import { giveNoticeSchema } from '@bm/shared/api/leases';
import { useGiveNotice } from '../../lib/api/leases';
import { errorText } from '../../lib/api/errorText';
import { todayDhaka } from '../../lib/dates';

export interface GiveNoticeDialogProps {
  leaseId: string;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

/** Give notice: pick the planned move-out date (today or later). Used by the landlord and the tenant. */
export function GiveNoticeDialog({ leaseId, isOpen, onClose, onSuccess }: GiveNoticeDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const mutation = useGiveNotice(leaseId);
  const today = todayDhaka();
  const [moveOutDate, setMoveOutDate] = useState(today);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!giveNoticeSchema.safeParse({ moveOutDate }).success || moveOutDate < today) {
      setError(t('moveOut.validation.dateFuture'));
      return;
    }
    try {
      await mutation.mutateAsync({ moveOutDate });
      onSuccess?.();
      onClose();
    } catch (err) {
      setError(errorText(err, t('status.error')));
    }
  };

  return (
    <div className="dialog-layer" data-modal data-modal-cover>
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog grid-cols-1">
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div className="min-w-0">
            <h2 id={titleId} className="dialog__title">
              {t('moveOut.noticeTitle')}
            </h2>
            <p className="text-xs text-fg-muted mt-0.5">{t('moveOut.noticeDesc')}</p>
          </div>
          <button type="button" onClick={onClose} className="icon-btn" aria-label={t('actions.close')}>
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div role="alert" className="field-error">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="field">
            <label htmlFor="notice-move-out-date" className="label">
              {t('moveOut.moveOutDate')}
            </label>
            <input
              id="notice-move-out-date"
              type="date"
              required
              min={today}
              value={moveOutDate}
              onChange={(e) => setMoveOutDate(e.target.value)}
              className="input"
            />
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-4 border-t border-border">
            <button type="button" onClick={onClose} className="btn btn--ghost">
              {t('actions.cancel')}
            </button>
            <button
              type="submit"
              disabled={mutation.isPending}
              aria-busy={mutation.isPending}
              className="btn btn--primary"
            >
              {mutation.isPending ? (
                <>
                  <span className="spinner mr-2" aria-hidden="true" />
                  {t('moveOut.noticeSaving')}
                </>
              ) : (
                <>
                  <Check className="h-4 w-4 mr-1.5" />
                  {t('moveOut.noticeConfirm')}
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
