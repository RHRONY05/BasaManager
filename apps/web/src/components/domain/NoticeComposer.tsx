import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, ChevronDown, Megaphone } from 'lucide-react';
import {
  createNoticeRequestSchema,
  updateNoticeRequestSchema,
  type Building,
  type NoticeDto,
} from '@bm/shared';
import { useCreateNotice, useUpdateNotice } from '../../lib/api/notices';
import { useToast } from '../ui/Toast';

export interface NoticeComposerProps {
  buildings: Building[];
  defaultBuildingId?: string;
  lockBuilding?: boolean;
  notice?: NoticeDto | null;
  onSuccess?: (notice: NoticeDto) => void;
  onCancel?: () => void;
}

function toDhakaDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(d);
}

function dateInputToDhakaIso(dateStr: string): string {
  return `${dateStr}T23:59:59+06:00`;
}

export function NoticeComposer({
  buildings,
  defaultBuildingId,
  lockBuilding = false,
  notice = null,
  onSuccess,
  onCancel,
}: NoticeComposerProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const baseId = useId();
  const isEditing = Boolean(notice);

  const createMutation = useCreateNotice();
  const updateMutation = useUpdateNotice();

  const initialBuildingId =
    notice?.buildingId ?? defaultBuildingId ?? (buildings.length > 0 ? buildings[0]!.id : '');

  const [buildingId, setBuildingId] = useState(initialBuildingId);
  const [title, setTitle] = useState(notice?.title ?? '');
  const [body, setBody] = useState(notice?.body ?? '');
  const [expiresDate, setExpiresDate] = useState(toDhakaDateInput(notice?.expiresAt));
  const [pinned, setPinned] = useState(notice?.pinned ?? false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedBuilding = buildings.find((b) => b.id === (buildingId || initialBuildingId));
  const effectiveBuildingId = buildingId || initialBuildingId;
  const isPending = createMutation.isPending || updateMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setSubmitError(null);

    const trimmedDate = expiresDate.trim();
    const expiresIso = trimmedDate ? dateInputToDhakaIso(trimmedDate) : null;

    const expiryChanged = !notice || trimmedDate !== toDhakaDateInput(notice.expiresAt);
    if (expiresIso && expiryChanged) {
      const parsed = new Date(expiresIso);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        setFieldErrors({ expiresAt: t('notices.validation.expiryFuture') });
        return;
      }
    }

    if (isEditing && notice) {
      const payload = {
        title: title.trim(),
        body: body.trim(),
        pinned,
        ...(expiryChanged ? { expiresAt: expiresIso } : {}),
      };
      const parsed = updateNoticeRequestSchema.safeParse(payload);
      if (!parsed.success) {
        const nextErrors: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const path = issue.path[0] ? String(issue.path[0]) : 'form';
          if (path === 'title') nextErrors.title = t('notices.validation.titleLength');
          else if (path === 'body') nextErrors.body = t('notices.validation.bodyRequired');
          else nextErrors[path] = issue.message;
        }
        setFieldErrors(nextErrors);
        return;
      }

      try {
        const updated = await updateMutation.mutateAsync({ id: notice.id, data: parsed.data });
        showToast(t('notices.updatedToast'), 'success');
        onSuccess?.(updated);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : t('status.error');
        setSubmitError(msg);
      }
      return;
    }

    if (!effectiveBuildingId) {
      setFieldErrors({ buildingId: t('notices.validation.buildingRequired') });
      return;
    }

    const payload = {
      buildingId: effectiveBuildingId,
      title: title.trim(),
      body: body.trim(),
      pinned,
      expiresAt: expiresIso ?? undefined,
    };
    const parsed = createNoticeRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const path = issue.path[0] ? String(issue.path[0]) : 'form';
        if (path === 'buildingId') nextErrors.buildingId = t('notices.validation.buildingRequired');
        else if (path === 'title') nextErrors.title = t('notices.validation.titleLength');
        else if (path === 'body') nextErrors.body = t('notices.validation.bodyRequired');
        else nextErrors[path] = issue.message;
      }
      setFieldErrors(nextErrors);
      return;
    }

    try {
      const created = await createMutation.mutateAsync(parsed.data);
      showToast(t('notices.postedToast'), 'success');
      setTitle('');
      setBody('');
      setExpiresDate('');
      setPinned(false);
      onSuccess?.(created);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('status.error');
      setSubmitError(msg);
    }
  };

  const buildingSelectId = `${baseId}-building`;
  const titleInputId = `${baseId}-title`;
  const bodyInputId = `${baseId}-body`;
  const expiryInputId = `${baseId}-expiry`;
  const expiryHintId = `${baseId}-expiry-hint`;
  const pinLabelId = `${baseId}-pin`;

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {submitError && (
        <div role="alert" className="banner banner--danger">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="banner__body">
            <span>{submitError}</span>
          </div>
        </div>
      )}

      <div className="field">
        <label className="label" htmlFor={buildingSelectId}>
          {t('notices.buildingLabel')}
        </label>
        <div className="select-wrap">
          <select
            id={buildingSelectId}
            value={effectiveBuildingId}
            onChange={(e) => setBuildingId(e.target.value)}
            disabled={isEditing || lockBuilding || buildings.length === 0 || isPending}
            aria-invalid={Boolean(fieldErrors.buildingId)}
            className="select"
          >
            {buildings.length === 0 ? (
              <option value="">{t('notices.selectBuilding')}</option>
            ) : (
              buildings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))
            )}
          </select>
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </div>
        {fieldErrors.buildingId && (
          <p className="field-error" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{fieldErrors.buildingId}</span>
          </p>
        )}
      </div>

      <div className="field">
        <label className="label" htmlFor={titleInputId}>
          {t('notices.titleLabel')}
        </label>
        <input
          id={titleInputId}
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t('notices.titlePlaceholder')}
          maxLength={120}
          aria-invalid={Boolean(fieldErrors.title)}
          disabled={isPending}
          className="input"
        />
        {fieldErrors.title && (
          <p className="field-error" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{fieldErrors.title}</span>
          </p>
        )}
      </div>

      <div className="field">
        <label className="label" htmlFor={bodyInputId}>
          {t('notices.bodyLabel')}
        </label>
        <textarea
          id={bodyInputId}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t('notices.bodyPlaceholder')}
          maxLength={5000}
          rows={4}
          aria-invalid={Boolean(fieldErrors.body)}
          disabled={isPending}
          className="textarea"
        />
        {fieldErrors.body && (
          <p className="field-error" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{fieldErrors.body}</span>
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
        <div className="field">
          <label className="label" htmlFor={expiryInputId}>
            {t('notices.showUntilLabel')} <span className="label__opt">{t('notices.optional')}</span>
          </label>
          <input
            id={expiryInputId}
            type="date"
            value={expiresDate}
            onChange={(e) => setExpiresDate(e.target.value)}
            aria-describedby={expiryHintId}
            aria-invalid={Boolean(fieldErrors.expiresAt)}
            disabled={isPending}
            className="input"
          />
          <span className="hint" id={expiryHintId}>
            {t('notices.showUntilHint')}
          </span>
          {fieldErrors.expiresAt && (
            <p className="field-error" role="alert">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{fieldErrors.expiresAt}</span>
            </p>
          )}
        </div>

        <div className="field">
          <span className="label" id={pinLabelId}>
            {t('notices.pinToTop')}
          </span>
          <div className="pin-row">
            <span className="text-sm text-fg-secondary">{t('notices.pinToTopHint')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={pinned}
              aria-labelledby={pinLabelId}
              disabled={isPending}
              onClick={() => setPinned((prev) => !prev)}
              className="switch"
            />
          </div>
        </div>
      </div>

      {!isEditing && selectedBuilding && typeof selectedBuilding.occupiedCount === 'number' && (
        <p className="hint">
          {t('notices.goesToTenants', {
            count: selectedBuilding.occupiedCount,
            name: selectedBuilding.name,
          })}
        </p>
      )}

      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-2">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={isPending}
            className="btn btn--secondary w-full sm:w-auto"
          >
            {t('actions.cancel')}
          </button>
        )}
        <button
          type="submit"
          disabled={isPending || (!isEditing && buildings.length === 0)}
          aria-busy={isPending}
          className="btn btn--primary w-full sm:w-auto"
        >
          {isPending ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <Megaphone className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>
            {isPending
              ? isEditing
                ? t('notices.saving')
                : t('notices.posting')
              : isEditing
                ? t('notices.saveChanges')
                : t('notices.postNotice')}
          </span>
        </button>
      </div>
    </form>
  );
}
