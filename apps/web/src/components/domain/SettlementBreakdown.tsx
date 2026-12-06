import { useTranslation } from 'react-i18next';
import type { LeaseSettlement } from '@bm/shared/api/leases';
import { formatMoney, formatMonth } from '../../lib/format';

function Row({
  label,
  amount,
  strong,
  testId,
}: {
  label: string;
  amount: string;
  strong?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-3 py-1.5 border-b border-border/50 text-sm min-w-0 ${strong ? 'font-bold text-fg' : ''}`}
    >
      <span className="text-fg-secondary truncate min-w-0" title={label}>
        {label}
      </span>
      <span className="num shrink-0 font-semibold" data-testid={testId}>
        {amount}
      </span>
    </div>
  );
}

/** The Rule 7 move-out breakdown: final bill, earlier dues, deposit, credit and the outcome. */
export function SettlementBreakdown({ settlement }: { settlement: LeaseSettlement }) {
  const { t } = useTranslation();
  const s = settlement;
  return (
    <div className="space-y-4 min-w-0" data-testid="settlement-breakdown">
      {s.warnings.length > 0 && (
        <div
          role="status"
          className="p-3 bg-warning/10 border border-warning/30 rounded-lg text-sm text-fg min-w-0"
          data-testid="settlement-warnings"
        >
          <p className="font-semibold">{t('moveOut.warningsTitle')}</p>
          <ul className="list-disc pl-5 mt-1 space-y-1">
            {s.warnings.map((w) => (
              <li key={w} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}
      <section aria-labelledby="settlement-final-heading" className="min-w-0">
        <h3 id="settlement-final-heading" className="text-sm font-bold text-fg mb-1">
          {t('moveOut.finalBill')}
        </h3>
        {s.finalBill && s.finalBill.lines.length > 0 ? (
          <>
            {s.finalBill.lines.map((line, i) => (
              <Row key={`${line.kind}-${i}`} label={line.label} amount={formatMoney(line.amountPoisha)} />
            ))}
            <Row
              label={t('moveOut.finalBillTotal')}
              amount={formatMoney(s.finalBill.totalPoisha)}
              testId="settlement-final-total"
              strong
            />
          </>
        ) : (
          <p className="text-xs text-fg-muted">{t('moveOut.noFinalBill')}</p>
        )}
      </section>

      {s.unpaidBills.length > 0 && (
        <section aria-labelledby="settlement-unpaid-heading" className="min-w-0">
          <h3 id="settlement-unpaid-heading" className="text-sm font-bold text-fg mb-1">
            {t('moveOut.unpaidBills')}
          </h3>
          {s.unpaidBills.map((b) => (
            <Row key={b.billId} label={formatMonth(b.periodMonth)} amount={formatMoney(b.balancePoisha)} />
          ))}
        </section>
      )}

      <section aria-labelledby="settlement-totals-heading" className="min-w-0">
        <h3 id="settlement-totals-heading" className="text-sm font-bold text-fg mb-1">
          {t('moveOut.totals')}
        </h3>
        <Row
          label={t('moveOut.totalDues')}
          amount={formatMoney(s.totalDuesPoisha)}
          testId="settlement-total-dues"
        />
        <Row
          label={t('moveOut.depositHeld')}
          amount={formatMoney(s.depositHeldPoisha)}
          testId="settlement-deposit"
        />
        <Row
          label={t('moveOut.depositApplied')}
          amount={formatMoney(s.depositAppliedPoisha)}
          testId="settlement-deposit-applied"
        />
        <Row
          label={t('moveOut.depositRefunded')}
          amount={formatMoney(s.depositRefundedPoisha)}
          testId="settlement-deposit-refunded"
        />
        {s.creditRefundedPoisha > 0 && (
          <Row
            label={t('moveOut.creditRefunded')}
            amount={formatMoney(s.creditRefundedPoisha)}
            testId="settlement-credit-refunded"
          />
        )}
        <Row label={t('moveOut.credit')} amount={formatMoney(s.creditPoisha)} testId="settlement-credit" />
        {s.outcome === 'refund' ? (
          <Row
            label={t('moveOut.refund')}
            amount={formatMoney(s.refundPoisha)}
            testId="settlement-outcome-amount"
            strong
          />
        ) : s.outcome === 'tenant_owes' ? (
          <Row
            label={t('moveOut.tenantOwes')}
            amount={formatMoney(s.amountOwedPoisha)}
            testId="settlement-outcome-amount"
            strong
          />
        ) : (
          <Row label={t('moveOut.even')} amount={formatMoney(0)} testId="settlement-outcome-amount" strong />
        )}
      </section>
    </div>
  );
}
