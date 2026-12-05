import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpDown,
  BrushCleaning,
  CircleHelp,
  Droplets,
  Flame,
  Shield,
  Zap,
} from 'lucide-react';
import {
  createMaintenanceRequestSchema,
  maintenanceCategorySchema,
  maintenancePrioritySchema,
  type LeaseDto,
  type MaintenanceCategory,
  type MaintenancePriority,
} from '@bm/shared';
import { useActiveLease } from '../../lib/api/leases';
import { useCreateMaintenanceRequest } from '../../lib/api/maintenance';
import { PhotoPicker, type UploadedPhotoItem } from '../../components/domain/PhotoPicker';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { EmptyState } from '../../components/ui/EmptyState';
import { useToast } from '../../components/ui/Toast';

const CATEGORIES: Array<{ key: MaintenanceCategory; Icon: typeof Droplets }> = [
  { key: 'plumbing', Icon: Droplets },
  { key: 'electrical', Icon: Zap },
  { key: 'gas', Icon: Flame },
  { key: 'lift', Icon: ArrowUpDown },
  { key: 'cleaning', Icon: BrushCleaning },
  { key: 'security', Icon: Shield },
  { key: 'other', Icon: CircleHelp },
];

const PRIORITIES: readonly MaintenancePriority[] = ['low', 'normal', 'urgent'];

const requestNewFormSchema = createMaintenanceRequestSchema
  .omit({ category: true, priority: true, photoFileIds: true })
  .extend({
    category: maintenanceCategorySchema,
    priority: maintenancePrioritySchema,
    photoFileIds: z.array(z.string().uuid()).max(3),
  });

type RequestNewFormValues = z.infer<typeof requestNewFormSchema>;

function RequestNewForm({ lease }: { lease: LeaseDto }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const createMutation = useCreateMaintenanceRequest();

  const [photos, setPhotos] = useState<UploadedPhotoItem[]>([]);
  const [isUploadingPhotos, setIsUploadingPhotos] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<RequestNewFormValues>({
    resolver: zodResolver(requestNewFormSchema),
    defaultValues: {
      leaseId: lease.id,
      category: 'plumbing',
      priority: 'normal',
      title: '',
      description: '',
      photoFileIds: [],
    },
  });

  const selectedCategory = watch('category');
  const selectedPriority = watch('priority');

  const handlePhotosChange = (next: UploadedPhotoItem[]) => {
    setPhotos(next);
    setValue(
      'photoFileIds',
      next.map((p) => p.fileId),
      { shouldValidate: true },
    );
  };

  const onSubmit = async (values: RequestNewFormValues) => {
    setSubmitError(null);
    try {
      const created = await createMutation.mutateAsync({
        leaseId: values.leaseId,
        category: values.category,
        priority: values.priority,
        title: values.title,
        description: values.description,
        photoFileIds: values.photoFileIds,
      });
      showToast(t('maintenance.requestCreated'), 'success');
      navigate(`/t/requests/${created.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('status.error');
      setSubmitError(msg);
      showToast(msg, 'error');
    }
  };

  const isBusy = createMutation.isPending || isUploadingPhotos;

  return (
    <form
      onSubmit={(e) => void handleSubmit(onSubmit)(e)}
      className="card space-y-5"
      aria-label={t('maintenance.newRequest')}
      data-testid="request-new-form"
      noValidate
    >
      {submitError && (
        <div role="alert" className="banner banner--danger">
          <AlertCircle aria-hidden="true" />
          <div className="banner__body">{submitError}</div>
        </div>
      )}

      <fieldset className="field">
        <legend className="label">{t('maintenance.categoryLabel')}</legend>
        <div className="tiles tiles--7" role="radiogroup" aria-label={t('maintenance.categoryLabel')}>
          {CATEGORIES.map(({ key, Icon }) => {
            const checked = selectedCategory === key;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={checked}
                data-allow-wrap
                onClick={() => setValue('category', key, { shouldValidate: true })}
                className="tile"
              >
                <Icon aria-hidden="true" />
                <span>{t(`maintenance.category.${key}`)}</span>
              </button>
            );
          })}
        </div>
        {errors.category && (
          <p role="alert" className="field-error">
            {errors.category.message}
          </p>
        )}
      </fieldset>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
        <div className="field">
          <label className="label" htmlFor="req-title">
            {t('maintenance.titleLabel')}
          </label>
          <input
            id="req-title"
            type="text"
            maxLength={120}
            placeholder={t('maintenance.titlePlaceholder')}
            aria-invalid={errors.title ? 'true' : undefined}
            aria-describedby={errors.title ? 'req-title-error' : undefined}
            {...register('title')}
            className="input"
          />
          {errors.title && (
            <p id="req-title-error" role="alert" className="field-error">
              <AlertCircle aria-hidden="true" />
              <span>{errors.title.message}</span>
            </p>
          )}
        </div>

        <div className="field">
          <span className="label" id="req-prio-label">
            {t('maintenance.priorityLabel')}
          </span>
          <div className="segmented segmented--block" role="group" aria-labelledby="req-prio-label">
            {PRIORITIES.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={selectedPriority === p}
                onClick={() => setValue('priority', p, { shouldValidate: true })}
              >
                {t(`maintenance.priority.${p}`)}
              </button>
            ))}
          </div>
          <span className="hint">{t('maintenance.priorityHint')}</span>
        </div>
      </div>

      <div className="field">
        <label className="label" htmlFor="req-description">
          {t('maintenance.descriptionLabel')}
        </label>
        <textarea
          id="req-description"
          maxLength={2000}
          placeholder={t('maintenance.descriptionPlaceholder')}
          aria-invalid={errors.description ? 'true' : undefined}
          aria-describedby={errors.description ? 'req-description-error' : undefined}
          {...register('description')}
          className="textarea"
        />
        {errors.description && (
          <p id="req-description-error" role="alert" className="field-error">
            <AlertCircle aria-hidden="true" />
            <span>{errors.description.message}</span>
          </p>
        )}
      </div>

      <div className="field">
        <span className="label">
          {t('maintenance.photosLabel')} <span className="label__opt">{t('maintenance.photosHint')}</span>
        </span>
        <PhotoPicker
          photos={photos}
          onChange={handlePhotosChange}
          onUploadingChange={setIsUploadingPhotos}
          maxPhotos={3}
        />
      </div>

      {/* Desktop actions */}
      <div className="hidden md:flex justify-end gap-2 pt-4 border-t border-border-muted">
        <PrefetchLink to="/t/requests" className="btn btn--ghost">
          {t('actions.cancel')}
        </PrefetchLink>
        <button
          type="submit"
          disabled={isBusy}
          aria-busy={createMutation.isPending}
          className="btn btn--primary"
        >
          {createMutation.isPending && <span className="spinner" aria-hidden="true" />}
          <span>
            {createMutation.isPending ? t('maintenance.sendingRequest') : t('maintenance.sendRequest')}
          </span>
        </button>
      </div>

      {/* Mobile sticky action bar */}
      <div className="md:hidden action-bar">
        <button
          type="submit"
          disabled={isBusy}
          aria-busy={createMutation.isPending}
          className="btn btn--primary btn--block"
        >
          {createMutation.isPending && <span className="spinner" aria-hidden="true" />}
          <span>
            {createMutation.isPending ? t('maintenance.sendingRequest') : t('maintenance.sendRequest')}
          </span>
        </button>
      </div>
    </form>
  );
}

export default function RequestNewPage() {
  const { t } = useTranslation();
  const { data: lease, isPending, isError, error, refetch } = useActiveLease();

  const unitLabel = lease?.unit?.label
    ? t('leases.unitWithLabel', { label: lease.unit.label })
    : t('tenantPortal.leaseTitle');

  return (
    <div className="space-y-6 max-w-2xl mx-auto min-w-0">
      <div className="space-y-2">
        <PrefetchLink to="/t/requests" className="btn btn--ghost inline-flex justify-self-start">
          <ArrowLeft aria-hidden="true" />
          <span>{t('nav.requests')}</span>
        </PrefetchLink>
        <h1 className="t-title text-fg">{t('maintenance.newRequest')}</h1>
        <p className="secondary t-sm">{t('maintenance.newRequestDesc', { unit: unitLabel })}</p>
      </div>

      {isPending ? (
        <div data-skeleton aria-busy="true" className="card space-y-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : isError ? (
        <ErrorState message={error?.message} onRetry={() => void refetch()} />
      ) : !lease ? (
        <div data-testid="request-new-empty-lease">
          <EmptyState
            title={t('tenantPortal.noActiveLease')}
            description={t('tenantPortal.noActiveLeaseDesc')}
            action={
              <PrefetchLink to="/t/requests" className="btn btn--secondary">
                {t('actions.back')}
              </PrefetchLink>
            }
          />
        </div>
      ) : (
        <RequestNewForm lease={lease} />
      )}
    </div>
  );
}
