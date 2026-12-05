import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { uuidSchema } from '@bm/shared/api/common';
import { AlertCircle, Building2, CheckCircle2, ChevronDown, Download, FileText } from 'lucide-react';
import { useAuth } from '../../app/auth/AuthContext';
import { useBuildings } from '../../lib/api/buildings';
import { useLeases } from '../../lib/api/leases';
import { isSignedUrlReady, useCreateStatement, useStatementFileUrl } from '../../lib/api/reports';
import { Skeleton } from '../../components/ui/Skeleton';
import { ErrorState } from '../../components/ui/ErrorState';

function currentDhakaDateParts(): { month: string; firstOfMonth: string; today: string } {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const month = today.slice(0, 7);
  return {
    month,
    firstOfMonth: `${month}-01`,
    today,
  };
}

export default function ReportsPage() {
  const { t } = useTranslation();
  const defaults = currentDhakaDateParts();

  // The monthly-statement email links to /l/reports?statement=<fileId>: poll and offer that exact PDF.
  const [searchParams] = useSearchParams();
  const linked = uuidSchema.safeParse(searchParams.get('statement'));
  const linkedFileId = linked.success ? linked.data : null;
  // The link also names the organisation (&org=<orgId>): switch to it when the user is a member of it, else ignore.
  const { memberships, activeOrg, switchOrg } = useAuth();
  const linkedOrg = uuidSchema.safeParse(searchParams.get('org'));
  const linkedOrgId =
    linkedFileId && linkedOrg.success && memberships.some((m) => m.orgId === linkedOrg.data)
      ? linkedOrg.data
      : null;
  const mustSwitchOrg = linkedOrgId !== null && linkedOrgId !== activeOrg?.orgId;
  useEffect(() => {
    if (mustSwitchOrg && linkedOrgId) switchOrg(linkedOrgId);
  }, [mustSwitchOrg, linkedOrgId, switchOrg]);
  // Do not poll the file until the right organisation is active (a wrong-org poll would 404 into "render failed").
  const linkedFileUrl = useStatementFileUrl(mustSwitchOrg ? null : linkedFileId);
  const linkedReady = isSignedUrlReady(linkedFileUrl.data) ? linkedFileUrl.data : null;

  const {
    data: buildings = [],
    isPending: buildingsPending,
    isError: buildingsError,
    error: buildingsErr,
    refetch: refetchBuildings,
  } = useBuildings();

  const {
    data: leases = [],
    isPending: leasesPending,
    isError: leasesError,
    error: leasesErr,
    refetch: refetchLeases,
  } = useLeases();

  const [buildingIdChoice, setBuildingIdChoice] = useState<string>('');
  const [month, setMonth] = useState<string>(defaults.month);
  const [buildingFileId, setBuildingFileId] = useState<string | null>(null);
  const [buildingSubmitError, setBuildingSubmitError] = useState<string | null>(null);

  const [leaseIdChoice, setLeaseIdChoice] = useState<string>('');
  const [fromDate, setFromDate] = useState<string>(defaults.firstOfMonth);
  const [toDate, setToDate] = useState<string>(defaults.today);
  const [leaseFileId, setLeaseFileId] = useState<string | null>(null);
  const [leaseSubmitError, setLeaseSubmitError] = useState<string | null>(null);

  const selectedBuildingId = buildingIdChoice || buildings[0]?.id || '';
  const selectedLeaseId = leaseIdChoice || leases[0]?.id || '';

  const createBuildingStatement = useCreateStatement();
  const createLeaseStatement = useCreateStatement();

  const buildingFileUrl = useStatementFileUrl(buildingFileId);
  const leaseFileUrl = useStatementFileUrl(leaseFileId);

  const handleGenerateBuilding = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedBuildingId || !month) return;
    setBuildingSubmitError(null);
    setBuildingFileId(null);
    try {
      const res = await createBuildingStatement.mutateAsync({
        buildingId: selectedBuildingId,
        month,
      });
      setBuildingFileId(res.fileId);
    } catch (err) {
      setBuildingSubmitError(err instanceof Error ? err.message : t('reports.renderFailed'));
    }
  };

  const handleGenerateLease = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedLeaseId || !fromDate || !toDate) return;
    if (fromDate > toDate) {
      setLeaseSubmitError(t('reports.invalidDateRange'));
      return;
    }
    setLeaseSubmitError(null);
    setLeaseFileId(null);
    try {
      const res = await createLeaseStatement.mutateAsync({
        leaseId: selectedLeaseId,
        from: fromDate,
        to: toDate,
      });
      setLeaseFileId(res.fileId);
    } catch (err) {
      setLeaseSubmitError(err instanceof Error ? err.message : t('reports.renderFailed'));
    }
  };

  const buildingReady = isSignedUrlReady(buildingFileUrl.data) ? buildingFileUrl.data : null;
  const leaseReady = isSignedUrlReady(leaseFileUrl.data) ? leaseFileUrl.data : null;

  return (
    <div className="space-y-6 max-w-5xl min-w-0">
      <div className="page-head">
        <div className="page-head__text">
          <h1 className="t-title text-fg break-words">{t('headings.reports')}</h1>
          <p className="text-sm text-fg-muted">{t('reports.subtitle')}</p>
        </div>
      </div>

      {linkedFileId && (
        <section className="card" aria-labelledby="linked-statement-heading" data-testid="linked-statement">
          <div className="space-y-1">
            <div className="row">
              <FileText className="h-5 w-5 text-accent shrink-0" aria-hidden="true" />
              <h2 id="linked-statement-heading" className="card__title">
                {t('reports.emailedStatementTitle')}
              </h2>
            </div>
            <p className="text-sm text-fg-secondary">{t('reports.emailedStatementDesc')}</p>
          </div>
          {linkedFileUrl.isError ? (
            <div className="banner banner--danger" role="alert">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="banner__body">
                <span className="banner__title">{t('reports.renderFailed')}</span>
              </div>
            </div>
          ) : linkedReady ? (
            <div className="banner banner--success flex-wrap" role="status" aria-live="polite">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="banner__body">
                <span className="banner__title">{t('reports.renderReady')}</span>
              </div>
              <div className="banner__actions">
                <a
                  href={linkedReady.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  download
                  className="btn btn--primary min-h-tap"
                  data-testid="download-linked-statement"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{t('reports.downloadPdf')}</span>
                </a>
              </div>
            </div>
          ) : (
            <div className="banner banner--info" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <div className="banner__body">
                <span className="banner__title">{t('reports.rendering')}</span>
              </div>
            </div>
          )}
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Building Monthly Statement */}
        <section className="card" aria-labelledby="building-statement-heading">
          <div className="space-y-1">
            <div className="row">
              <Building2 className="h-5 w-5 text-accent shrink-0" aria-hidden="true" />
              <h2 id="building-statement-heading" className="card__title">
                {t('reports.buildingStatementTitle')}
              </h2>
            </div>
            <p className="text-sm text-fg-secondary">{t('reports.buildingStatementDesc')}</p>
          </div>

          {buildingsPending ? (
            <div data-skeleton aria-busy="true" className="space-y-3">
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-40" />
            </div>
          ) : buildingsError ? (
            <ErrorState
              message={buildingsErr?.message ?? t('status.error')}
              onRetry={() => void refetchBuildings()}
            />
          ) : buildings.length === 0 ? (
            <p className="text-sm text-fg-muted">{t('reports.noBuildingsDesc')}</p>
          ) : (
            <form className="form" onSubmit={(e) => void handleGenerateBuilding(e)}>
              <div className="field">
                <label className="label" htmlFor="report-building-select">
                  {t('reports.buildingLabel')}
                </label>
                <div className="select-wrap">
                  <select
                    id="report-building-select"
                    className="select"
                    value={selectedBuildingId}
                    onChange={(e) => setBuildingIdChoice(e.target.value)}
                  >
                    {buildings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </div>
              </div>

              <div className="field">
                <label className="label" htmlFor="report-building-month">
                  {t('reports.monthLabel')}
                </label>
                <input
                  id="report-building-month"
                  type="month"
                  className="input"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                  required
                />
              </div>

              {buildingSubmitError && (
                <div className="field-error" role="alert">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{buildingSubmitError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={createBuildingStatement.isPending || !selectedBuildingId}
                aria-busy={createBuildingStatement.isPending}
                className="btn btn--primary min-h-tap"
                data-testid="generate-building-statement"
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span>
                  {createBuildingStatement.isPending
                    ? t('reports.generating')
                    : t('reports.generateStatement')}
                </span>
              </button>

              {buildingFileId && (
                <div data-testid="building-statement-status">
                  {buildingFileUrl.isError ? (
                    <div className="banner banner--danger" role="alert">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="banner__body">
                        <span className="banner__title">{t('reports.renderFailed')}</span>
                      </div>
                    </div>
                  ) : buildingReady ? (
                    <div className="banner banner--success flex-wrap" role="status" aria-live="polite">
                      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="banner__body">
                        <span className="banner__title">{t('reports.renderReady')}</span>
                      </div>
                      <div className="banner__actions">
                        <a
                          href={buildingReady.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          download
                          className="btn btn--primary min-h-tap"
                          data-testid="download-building-statement"
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          <span>{t('reports.downloadPdf')}</span>
                        </a>
                      </div>
                    </div>
                  ) : (
                    <div className="banner banner--info" role="status" aria-live="polite">
                      <span className="spinner" aria-hidden="true" />
                      <div className="banner__body">
                        <span className="banner__title">{t('reports.rendering')}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </form>
          )}
        </section>

        {/* Lease Date Range Statement */}
        <section className="card" aria-labelledby="lease-statement-heading">
          <div className="space-y-1">
            <div className="row">
              <FileText className="h-5 w-5 text-accent shrink-0" aria-hidden="true" />
              <h2 id="lease-statement-heading" className="card__title">
                {t('reports.leaseStatementTitle')}
              </h2>
            </div>
            <p className="text-sm text-fg-secondary">{t('reports.leaseStatementDesc')}</p>
          </div>

          {leasesPending ? (
            <div data-skeleton aria-busy="true" className="space-y-3">
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-full" />
              <Skeleton className="h-11 w-40" />
            </div>
          ) : leasesError ? (
            <ErrorState
              message={leasesErr?.message ?? t('status.error')}
              onRetry={() => void refetchLeases()}
            />
          ) : leases.length === 0 ? (
            <p className="text-sm text-fg-muted">{t('reports.noLeasesDesc')}</p>
          ) : (
            <form className="form" onSubmit={(e) => void handleGenerateLease(e)}>
              <div className="field">
                <label className="label" htmlFor="report-lease-select">
                  {t('reports.leaseLabel')}
                </label>
                <div className="select-wrap">
                  <select
                    id="report-lease-select"
                    className="select"
                    value={selectedLeaseId}
                    onChange={(e) => setLeaseIdChoice(e.target.value)}
                  >
                    {leases.map((lease) => {
                      const primaryTenant = lease.tenants?.find((m) => m.isPrimary) ?? lease.tenants?.[0];
                      const unitLabel = lease.unit?.label ?? '—';
                      const bldName = lease.unit?.buildingName ? ` (${lease.unit.buildingName})` : '';
                      const tenantPart = primaryTenant ? ` — ${primaryTenant.fullName}` : '';
                      return (
                        <option key={lease.id} value={lease.id}>
                          {`Unit ${unitLabel}${bldName}${tenantPart}`}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="field">
                  <label className="label" htmlFor="report-lease-from">
                    {t('reports.fromDate')}
                  </label>
                  <input
                    id="report-lease-from"
                    type="date"
                    className="input"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    required
                  />
                </div>

                <div className="field">
                  <label className="label" htmlFor="report-lease-to">
                    {t('reports.toDate')}
                  </label>
                  <input
                    id="report-lease-to"
                    type="date"
                    className="input"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    required
                  />
                </div>
              </div>

              {leaseSubmitError && (
                <div className="field-error" role="alert">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{leaseSubmitError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={createLeaseStatement.isPending || !selectedLeaseId}
                aria-busy={createLeaseStatement.isPending}
                className="btn btn--primary min-h-tap"
                data-testid="generate-lease-statement"
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span>
                  {createLeaseStatement.isPending ? t('reports.generating') : t('reports.generateStatement')}
                </span>
              </button>

              {leaseFileId && (
                <div data-testid="lease-statement-status">
                  {leaseFileUrl.isError ? (
                    <div className="banner banner--danger" role="alert">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="banner__body">
                        <span className="banner__title">{t('reports.renderFailed')}</span>
                      </div>
                    </div>
                  ) : leaseReady ? (
                    <div className="banner banner--success flex-wrap" role="status" aria-live="polite">
                      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="banner__body">
                        <span className="banner__title">{t('reports.renderReady')}</span>
                      </div>
                      <div className="banner__actions">
                        <a
                          href={leaseReady.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          download
                          className="btn btn--primary min-h-tap"
                          data-testid="download-lease-statement"
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          <span>{t('reports.downloadPdf')}</span>
                        </a>
                      </div>
                    </div>
                  ) : (
                    <div className="banner banner--info" role="status" aria-live="polite">
                      <span className="spinner" aria-hidden="true" />
                      <div className="banner__body">
                        <span className="banner__title">{t('reports.rendering')}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
