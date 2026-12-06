import { formatTaka } from './receipt.template.js';
import { BASE_STYLES, escapeHtml } from './statement.template.js';

export interface SettlementTemplateLine {
  kind: string;
  label: string;
  amountPoisha: number;
}

export interface SettlementTemplateData {
  orgName: string;
  buildingName: string;
  unitLabel: string;
  tenantName: string;
  moveOutDate: string;
  generatedAt: string;
  finalBill: { lines: SettlementTemplateLine[]; totalPoisha: number } | null;
  unpaidBills: Array<{ periodMonth: string; balancePoisha: number }>;
  totalDuesPoisha: number;
  depositHeldPoisha: number;
  creditPoisha: number;
  /** Deposit entries written by the end-lease transaction. */
  depositAppliedPoisha: number;
  depositRefundedPoisha: number;
  /** Lease credit paid back to the tenant (refund minus the deposit refunded); a row only when > 0. */
  creditRefundedPoisha?: number;
  settlementPoisha: number;
  refundPoisha: number;
  amountOwedPoisha: number;
  outcome: 'refund' | 'tenant_owes' | 'even';
}

const OUTCOME_LABEL: Record<SettlementTemplateData['outcome'], string> = {
  refund: 'Refund due to tenant',
  tenant_owes: 'Amount owed by tenant',
  even: 'Settled, nothing to pay',
};

/** Rule 7 breakdown of a move-out: final bill, unpaid bills, deposit applied and refunded, the amount owed. */
export function renderSettlementHtml(data: SettlementTemplateData): string {
  const billRows = (data.finalBill?.lines ?? [])
    .map(
      (l) => `
          <tr>
            <td>${escapeHtml(l.label)}</td>
            <td class="num">${escapeHtml(formatTaka(l.amountPoisha))}</td>
          </tr>`,
    )
    .join('\n');
  const finalBillHtml = data.finalBill
    ? `${billRows}
          <tr class="totals">
            <td>Final bill total</td>
            <td class="num">${escapeHtml(formatTaka(data.finalBill.totalPoisha))}</td>
          </tr>`
    : `<tr><td colspan="2" class="empty-row">No final bill for the move-out month (its bill was voided).</td></tr>`;

  const unpaidHtml =
    data.unpaidBills.length > 0
      ? data.unpaidBills
          .map(
            (b) => `
          <tr>
            <td>${escapeHtml(b.periodMonth.slice(0, 7))}</td>
            <td class="num">${escapeHtml(formatTaka(b.balancePoisha))}</td>
          </tr>`,
          )
          .join('\n')
      : `<tr><td colspan="2" class="empty-row">No unpaid bills.</td></tr>`;

  const headline =
    data.outcome === 'refund'
      ? data.refundPoisha
      : data.outcome === 'tenant_owes'
        ? data.amountOwedPoisha
        : 0;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Move-out Settlement - ${escapeHtml(data.unitLabel)} (${escapeHtml(data.moveOutDate)})</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand-title">BasaManager</div>
      <div class="org-subtitle">${escapeHtml(data.orgName)}</div>
      <div class="org-subtitle">${escapeHtml(data.buildingName)} · Unit ${escapeHtml(data.unitLabel)}</div>
      <div class="org-subtitle">Tenant: ${escapeHtml(data.tenantName)}</div>
    </div>
    <div class="meta-right">
      <div class="doc-title">Move-out Settlement</div>
      <div>Move-out date: ${escapeHtml(data.moveOutDate)}</div>
      <div>Generated: ${escapeHtml(data.generatedAt)}</div>
    </div>
  </div>

  <div class="summary-grid">
    <div class="summary-card">
      <div class="summary-label">Deposit held</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.depositHeldPoisha))}</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">Total dues</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totalDuesPoisha))}</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">${escapeHtml(OUTCOME_LABEL[data.outcome])}</div>
      <div class="summary-value">${escapeHtml(formatTaka(headline))}</div>
    </div>
  </div>

  <h2>Final bill (move-out month, prorated)</h2>
  <table>
    <thead><tr><th>Item</th><th class="num">Amount</th></tr></thead>
    <tbody>
      ${finalBillHtml}
    </tbody>
  </table>

  <h2>Unpaid earlier bills</h2>
  <table>
    <thead><tr><th>Month</th><th class="num">Balance</th></tr></thead>
    <tbody>
      ${unpaidHtml}
    </tbody>
  </table>

  <h2>Settlement</h2>
  <table>
    <tbody>
      <tr><td>Deposit held</td><td class="num">${escapeHtml(formatTaka(data.depositHeldPoisha))}</td></tr>
      <tr><td>Less: total dues</td><td class="num">${escapeHtml(formatTaka(data.totalDuesPoisha))}</td></tr>
      <tr><td>Plus: credit on the lease</td><td class="num">${escapeHtml(formatTaka(data.creditPoisha))}</td></tr>
      <tr class="totals"><td>${escapeHtml(OUTCOME_LABEL[data.outcome])}</td><td class="num">${escapeHtml(formatTaka(headline))}</td></tr>
      <tr><td>Deposit applied to dues</td><td class="num">${escapeHtml(formatTaka(data.depositAppliedPoisha))}</td></tr>
      <tr><td>Deposit refunded</td><td class="num">${escapeHtml(formatTaka(data.depositRefundedPoisha))}</td></tr>
      ${
        (data.creditRefundedPoisha ?? 0) > 0
          ? `<tr><td>Credit refunded</td><td class="num">${escapeHtml(formatTaka(data.creditRefundedPoisha ?? 0))}</td></tr>`
          : ''
      }
    </tbody>
  </table>

  <div class="footer">Generated automatically by BasaManager. All amounts in BDT (৳).</div>
</body>
</html>`;
}
