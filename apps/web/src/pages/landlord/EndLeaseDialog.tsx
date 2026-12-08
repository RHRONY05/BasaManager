import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Check, X } from 'lucide-react';
import { ApiRequestError } from '../../lib/api/client';
import { errorText } from '../../lib/api/errorText';
import { useEndLease, useSettlementPreview, type EndLeaseResult } from '../../lib/api/leases';
import { SettlementBreakdown } from '../../components/domain/SettlementBreakdown';
import { SettlementPdfLink } from '../../components/domain/SettlementPdfLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { todayDhaka } from '../../lib/dates';

export interface EndLeaseDialogProps {
  leaseId: string;
  isOpen: boolean;
  onClose: () => void;
  /** Planned move-out date when notice was given; otherwise today. */
  defaultMoveOutDate?: string | null;
  /** Submeter units need the meter reading; the unit's mode is not in the lease payload, so this is a hint. */
  askReading?: boolean;
}

const READING_REGEX = /^\d+$/;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** End a lease: move-out date (+ reading) -> live Rule 7 preview -> confirm -> result + settlement PDF. */
export function EndLeaseDialog({
  leaseId,
  isOpen,
  onClose,
  defaultMoveOutDate,
  askReading = false,
}: EndLeaseDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const endMutation = useEndLease(leaseId);
  const [moveOutDate, setMoveOutDate] = useState(defaultMoveOutDate ?? todayDhaka());
  const [reading, setReading] = useState('');
  const [result, setResult] = useState<EndLeaseResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const readingValid = reading === '' || READING_REGEX.test(reading);
  const readingNumber = reading !== '' && readingValid ? Number(reading) : undefined;
  const debouncedDate = useDebounced(moveOutDate, 300);
  const debouncedReading = useDebounced(readingNumber, 300);
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(moveOutDate);

  const preview = useSettlementPreview(
    leaseId,
    debouncedDate,
    debouncedReading,
    isOpen && result === null && dateValid && readingValid,
  );

  if (!isOpen) return null;

  const readingDetail = (err: unknown): boolean =>
    err instanceof ApiRequestError && Boolean(err.details?.some((d) => d.path === 'moveOutReading'));
  const showReading = askReading || readingDetail(preview.error) || reading !== '';
  const previewSettled = debouncedDate === moveOutDate && debouncedReading === readingNumber;

  const handleConfirm = async () => {
    setError(null);
    try {
      const res = await endMutation.mutateAsync({
        moveOutDate,
        ...(readingNumber !== undefined ? { moveOutReading: readingNumber } : {}),
      });
      setResult(res);
    } catch (err) {
      setError(errorText(err, t('status.error')));
    }
  };

  const previewError = preview.isError ? errorText(preview.error, t('status.error')) : null;

  return (
    <div className="dialog-layer" data-modal data-modal-cover>
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog grid-cols-1">
        <div className="flex items-center justify-between pb-3 border-b border-border">
          <div className="min-w-0">
            <h2 id={titleId} className="dialog__title">
              {result ? t('moveOut.endedTitle') : t('moveOut.endTitle')}
            </h2>
            <p className="text-xs text-fg-muted mt-0.5">
              {result ? t('moveOut.endedDesc') : t('moveOut.endDesc')}
            </p>
          </div>
          <button type="button" onClick={onClose} className="icon-btn" aria-label={t('actions.close')}>
            <X className="h-5 w-5" />
          </button>
        </div>

        {result ? (
          <div className="space-y-4 pt-3 min-w-0">
            <p className="text-sm font-semibold text-fg" data-testid="end-result-status">
              {t(`leases.status.${result.status}`)}
            </p>
            <SettlementBreakdown settlement={result.settlement} />
            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 pt-4 border-t border-border">
              <SettlementPdfLink fileId={result.settlementFileId} />
              <button type="button" onClick={onClose} className="btn btn--primary">
                {t('actions.close')}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 pt-3 min-w-0">
            <div className="field">
              <label htmlFor="end-move-out-date" className="label">
                {t('moveOut.moveOutDate')}
              </label>
              <input
                id="end-move-out-date"
                type="date"
                required
                value={moveOutDate}
                onChange={(e) => setMoveOutDate(e.target.value)}
                className="input"
              />
            </div>

            {showReading && (
              <div className="field">
                <label htmlFor="end-move-out-reading" className="label">
                  {t('moveOut.moveOutReading')}
                </label>
                <input
                  id="end-move-out-reading"
                  type="text"
                  inputMode="numeric"
                  value={reading}
                  onChange={(e) => setReading(e.target.value.trim())}
                  aria-invalid={!readingValid}
                  className="input input--num"
                />
                <p className="text-xs text-fg-muted mt-1">{t('moveOut.moveOutReadingHint')}</p>
                {!readingValid && (
                  <p className="text-xs text-danger mt-1">{t('moveOut.validation.reading')}</p>
                )}
              </div>
            )}

            {(previewError || error) && (
              <div role="alert" className="field-error">
                <AlertCircle className="h-5 w-5 shrink-0" />
                <span>{error ?? previewError}</span>
              </div>
            )}

            {preview.isFetching || !previewSettled ? (
              <div data-skeleton aria-busy="true" className="space-y-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : preview.data ? (
              <SettlementBreakdown settlement={preview.data} />
            ) : null}

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-4 border-t border-border">
              <button type="button" onClick={onClose} className="btn btn--ghost">
                {t('actions.cancel')}
              </button>
              <button
                data-writes
                type="button"
                onClick={() => void handleConfirm()}
                disabled={!preview.data || preview.isFetching || !previewSettled || endMutation.isPending}
                aria-busy={endMutation.isPending}
                className="btn btn--primary"
                data-testid="end-lease-confirm"
              >
                {endMutation.isPending ? (
                  <>
                    <span className="spinner mr-2" aria-hidden="true" />
                    {t('moveOut.ending')}
                  </>
                ) : (
                  <>
                    <Check className="h-4 w-4 mr-1.5" />
                    {t('moveOut.endConfirm')}
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
