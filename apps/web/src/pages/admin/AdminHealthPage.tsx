import { useTranslation } from 'react-i18next';
import { AlertTriangle, Building2, Clock, Shield, ShieldAlert } from 'lucide-react';
import type { HealthItemDto } from '@bm/shared';
import { useAdminHealth } from '../../lib/api/admin';
import { PrefetchLink } from '../../lib/router/PrefetchLink';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';
import { formatDate } from '../../lib/format';

function statusBadgeClass(status: string): string {
  const s = status.toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded' || s === 'ok') return 'badge--success';
  if (s === 'failed' || s === 'error' || s === 'flagged') return 'badge--danger';
  if (s === 'pending' || s === 'running' || s === 'processing' || s === 'stuck') return 'badge--warning';
  return 'badge--neutral';
}

interface HealthSectionProps {
  title: string;
  emptyText: string;
  items: HealthItemDto[];
  testId: string;
}

function HealthSection({ title, emptyText, items, testId }: HealthSectionProps) {
  const { t } = useTranslation();

  return (
    <section className="space-y-3 min-w-0" data-testid={testId}>
      <div className="section-head">
        <h2>{title}</h2>
        <span className="badge badge--neutral num">{items.length}</span>
      </div>

      {items.length === 0 ? (
        <div className="card card--tight text-sm text-fg-muted">{emptyText}</div>
      ) : (
        <>
          <div className="hidden md:block table-wrap" data-scroll-x>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('admin.colName')}</th>
                  <th scope="col">{t('admin.colStatus')}</th>
                  <th scope="col" className="r">
                    {t('admin.colAttempts')}
                  </th>
                  <th scope="col">{t('admin.colStarted')}</th>
                  <th scope="col">{t('admin.colFinished')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <div className="cell-stack">
                        <span className="font-semibold text-fg">{item.name}</span>
                        <span className="cell-meta font-mono">{item.id}</span>
                      </div>
                    </td>
                    <td>
                      <span className={`badge ${statusBadgeClass(item.status)}`}>{item.status}</span>
                    </td>
                    <td className="r mono num">{item.attempts ?? '—'}</td>
                    <td className="mono">{formatDate(item.at)}</td>
                    <td className="mono">{item.finishedAt ? formatDate(item.finishedAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="md:hidden list">
            {items.map((item) => (
              <div key={item.id} className="p-4 border-b border-border-muted last:border-b-0 space-y-1.5">
                <div className="flex items-start justify-between gap-2 min-w-0">
                  <span className="font-semibold text-sm text-fg break-words">{item.name}</span>
                  <span className={`badge ${statusBadgeClass(item.status)}`}>{item.status}</span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                  <span>{formatDate(item.at)}</span>
                  {item.attempts !== null && (
                    <span className="num">
                      {t('admin.colAttempts')}: {item.attempts}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export default function AdminHealthPage() {
  const { t } = useTranslation();
  const { data, isPending, isError, error, refetch } = useAdminHealth();

  return (
    <div className="space-y-6 max-w-6xl min-w-0">
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="t-title text-fg break-words">{t('headings.adminHealth')}</h1>
          <p className="text-sm text-fg-muted">{t('admin.healthSubtitle')}</p>
        </div>

        <div className="page-head__actions">
          <PrefetchLink to="/a" className="btn btn--secondary min-h-tap shrink-0">
            <Shield className="h-4 w-4" aria-hidden="true" />
            <span>{t('admin.backToOrgs')}</span>
          </PrefetchLink>
        </div>
      </div>

      {isError ? (
        <ErrorState message={error?.message ?? t('status.error')} onRetry={() => void refetch()} />
      ) : isPending || !data ? (
        <div data-skeleton aria-busy="true" className="space-y-6">
          <div className="kpis">
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
            <Skeleton className="h-28 w-full rounded-lg" />
          </div>
          <Skeleton className="h-56 w-full rounded-lg" />
        </div>
      ) : (
        <div className="space-y-6">
          <div className="kpis" data-testid="health-counts">
            <div className="kpi">
              <span className="kpi__label">
                <Building2 className="h-4 w-4 text-accent shrink-0" aria-hidden="true" />
                <span>{t('admin.countOrgs')}</span>
              </span>
              <span className="kpi__value">{data.counts.orgs}</span>
            </div>

            <div className="kpi">
              <span className="kpi__label">
                <ShieldAlert className="h-4 w-4 text-danger-primary shrink-0" aria-hidden="true" />
                <span>{t('admin.countSuspended')}</span>
              </span>
              <span
                className={`kpi__value ${data.counts.suspendedOrgs > 0 ? 'text-danger-text' : 'text-fg'}`}
              >
                {data.counts.suspendedOrgs}
              </span>
            </div>

            <div className="kpi">
              <span className="kpi__label">
                <Clock className="h-4 w-4 text-warning-primary shrink-0" aria-hidden="true" />
                <span>{t('admin.countOutboxPending')}</span>
              </span>
              <span className="kpi__value">{data.counts.outboxPending}</span>
            </div>

            <div className="kpi">
              <span className="kpi__label">
                <AlertTriangle className="h-4 w-4 text-danger-primary shrink-0" aria-hidden="true" />
                <span>{t('admin.countOutboxFailed')}</span>
              </span>
              <span
                className={`kpi__value ${data.counts.outboxFailed > 0 ? 'text-danger-text' : 'text-fg'}`}
              >
                {data.counts.outboxFailed}
              </span>
            </div>
          </div>

          <HealthSection
            title={t('admin.jobRunsTitle')}
            emptyText={t('admin.jobRunsEmpty')}
            items={data.jobRuns}
            testId="health-job-runs"
          />

          <HealthSection
            title={t('admin.failedOutboxTitle')}
            emptyText={t('admin.failedOutboxEmpty')}
            items={data.failedOutbox}
            testId="health-failed-outbox"
          />

          <HealthSection
            title={t('admin.flaggedIntentsTitle')}
            emptyText={t('admin.flaggedIntentsEmpty')}
            items={data.flaggedIntents}
            testId="health-flagged-intents"
          />

          <HealthSection
            title={t('admin.stuckIntentsTitle')}
            emptyText={t('admin.stuckIntentsEmpty')}
            items={data.stuckIntents}
            testId="health-stuck-intents"
          />
        </div>
      )}
    </div>
  );
}
