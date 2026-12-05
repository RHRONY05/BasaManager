import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChartColumn, FileText } from 'lucide-react';
import type { DashboardMonthlyHistoryItem } from '@bm/shared';
import { formatMoney, formatMonth } from '../../lib/format';

export interface CollectionChartProps {
  history: DashboardMonthlyHistoryItem[];
  currentMonth: string;
}

function formatShortMonthLabel(yearMonth: string): string {
  const dt = new Date(`${yearMonth}-01T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return yearMonth;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    month: 'short',
  }).format(dt);
}

function formatCompactMoney(poisha: number): string {
  const bdt = Math.round(poisha / 100);
  if (bdt <= 0) return '৳0';
  if (bdt >= 100_000) {
    const lakhs = bdt / 100_000;
    const text = Number.isInteger(lakhs) ? String(lakhs) : lakhs.toFixed(1).replace(/\.0$/, '');
    return `৳${text}L`;
  }
  if (bdt >= 1000) {
    const thousands = bdt / 1000;
    const text = Number.isInteger(thousands) ? String(thousands) : thousands.toFixed(1).replace(/\.0$/, '');
    return `৳${text}k`;
  }
  return `৳${bdt}`;
}

function niceScaleMaxPoisha(maxPoisha: number): number {
  if (maxPoisha <= 0) return 100_000;
  const maxBdt = Math.ceil(maxPoisha / 100);
  const step = maxBdt >= 200_000 ? 50_000 : maxBdt >= 40_000 ? 10_000 : maxBdt >= 4000 ? 1000 : 100;
  const roundedBdt = Math.ceil(maxBdt / step) * step;
  return Math.max(400, roundedBdt) * 100;
}

function collectionRate(item: DashboardMonthlyHistoryItem): number {
  if (item.billedPoisha <= 0) return 0;
  return Math.round((item.collectedPoisha / item.billedPoisha) * 100);
}

export function CollectionChart({ history, currentMonth }: CollectionChartProps) {
  const { t } = useTranslation();
  const [showTable, setShowTable] = useState(false);
  const [activeMonth, setActiveMonth] = useState<string | null>(null);

  const maxBilled = useMemo(
    () => history.reduce((max, item) => Math.max(max, item.billedPoisha, item.collectedPoisha), 0),
    [history],
  );
  const scaleMax = useMemo(() => niceScaleMaxPoisha(maxBilled), [maxBilled]);

  const yTicks = useMemo(
    () => [scaleMax, Math.round(scaleMax * 0.75), Math.round(scaleMax * 0.5), Math.round(scaleMax * 0.25), 0],
    [scaleMax],
  );

  const focusedItem = useMemo(() => {
    if (!history.length) return null;
    if (activeMonth) {
      const hit = history.find((item) => item.month === activeMonth);
      if (hit) return hit;
    }
    return history.find((item) => item.month === currentMonth) ?? history[history.length - 1] ?? null;
  }, [history, activeMonth, currentMonth]);

  return (
    <section className="card" aria-labelledby="collection-chart-heading">
      <div className="section-head">
        <h2 id="collection-chart-heading">{t('dashboard.chartHeading')}</h2>
        <button
          type="button"
          onClick={() => setShowTable((prev) => !prev)}
          className="btn btn--secondary min-h-tap shrink-0"
          data-testid="collection-chart-toggle"
        >
          {showTable ? (
            <ChartColumn className="h-4 w-4" aria-hidden="true" />
          ) : (
            <FileText className="h-4 w-4" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">
            {showTable ? t('dashboard.showAsChart') : t('dashboard.showAsTable')}
          </span>
          <span className="sm:hidden">
            {showTable ? t('dashboard.chartShort') : t('dashboard.tableShort')}
          </span>
        </button>
      </div>

      {history.length === 0 ? (
        <p className="text-sm text-fg-muted py-4">{t('dashboard.chartEmpty')}</p>
      ) : showTable ? (
        <div className="table-wrap" data-scroll-x>
          <table className="table" aria-label={t('dashboard.chartAriaLabel')}>
            <thead>
              <tr>
                <th scope="col">{t('dashboard.tableMonth')}</th>
                <th scope="col" className="r">
                  {t('dashboard.chartLegendBilled')}
                </th>
                <th scope="col" className="r">
                  {t('dashboard.chartLegendCollected')}
                </th>
                <th scope="col" className="r">
                  {t('dashboard.tableRate')}
                </th>
              </tr>
            </thead>
            <tbody>
              {history.map((item) => (
                <tr key={item.month}>
                  <td>{formatMonth(item.month)}</td>
                  <td className="r mono num">{formatMoney(item.billedPoisha)}</td>
                  <td className="r mono num">{formatMoney(item.collectedPoisha)}</td>
                  <td className="r mono num">{collectionRate(item)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart" role="region" aria-label={t('dashboard.chartAriaLabel')}>
          <div className="chart__legend">
            <span className="chart__key">
              <span className="chart__swatch" aria-hidden="true" />
              <span>{t('dashboard.chartLegendBilled')}</span>
            </span>
            <span className="chart__key">
              <span className="chart__swatch chart__swatch--collected" aria-hidden="true" />
              <span>{t('dashboard.chartLegendCollected')}</span>
            </span>
          </div>

          <div className="chart__body">
            <div className="chart__y" aria-hidden="true">
              {yTicks.map((tick, idx) => (
                <span key={idx}>{formatCompactMoney(tick)}</span>
              ))}
            </div>

            <div className="chart__plot">
              {history.map((item) => {
                const rate = collectionRate(item);
                const colHeightPct =
                  maxBilled > 0 && item.billedPoisha > 0
                    ? Math.max(6, Math.min(100, Math.round((item.billedPoisha / scaleMax) * 100)))
                    : 4;
                const fillHeightPct =
                  item.billedPoisha > 0
                    ? Math.max(0, Math.min(100, Math.round((item.collectedPoisha / item.billedPoisha) * 100)))
                    : 0;
                const label = t('dashboard.chartBarTooltip', {
                  month: formatMonth(item.month),
                  billed: formatMoney(item.billedPoisha),
                  collected: formatMoney(item.collectedPoisha),
                  rate,
                });

                return (
                  <div
                    key={item.month}
                    tabIndex={0}
                    aria-label={label}
                    className={
                      item.month === currentMonth ? 'chart__group chart__group--current' : 'chart__group'
                    }
                    onMouseEnter={() => setActiveMonth(item.month)}
                    onFocus={() => setActiveMonth(item.month)}
                    onClick={() => setActiveMonth(item.month)}
                  >
                    <div className="chart__col" style={{ height: `${colHeightPct}%` }}>
                      <span className="chart__rate">{rate}%</span>
                      <div className="chart__fill" style={{ height: `${fillHeightPct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>

            <span aria-hidden="true" />
            <div className="chart__axis">
              {history.map((item) => (
                <span key={item.month} title={formatMonth(item.month)}>
                  {formatShortMonthLabel(item.month)}
                </span>
              ))}
            </div>
          </div>

          {focusedItem && (
            <p className="chart__tooltip" role="status" aria-live="polite" data-testid="chart-summary">
              {t('dashboard.chartBarTooltip', {
                month: formatMonth(focusedItem.month),
                billed: formatMoney(focusedItem.billedPoisha),
                collected: formatMoney(focusedItem.collectedPoisha),
                rate: collectionRate(focusedItem),
              })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
