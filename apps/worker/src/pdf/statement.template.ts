import { formatTaka } from './receipt.template.js';

export interface BuildingStatementUnitRow {
  unitLabel: string;
  tenantName: string;
  billedPoisha: number;
  collectedPoisha: number;
  outstandingPoisha: number;
  billStatus: string;
}

export interface BuildingStatementTemplateData {
  orgName: string;
  buildingName: string;
  buildingAddress?: string | null;
  month: string;
  generatedAt: string;
  rows: BuildingStatementUnitRow[];
  totals: {
    billedPoisha: number;
    collectedPoisha: number;
    outstandingPoisha: number;
  };
}

export interface LeaseStatementBillRow {
  periodMonth: string;
  dueDate: string;
  status: string;
  totalPoisha: number;
  paidPoisha: number;
  balancePoisha: number;
}

export interface LeaseStatementPaymentRow {
  paidOn: string;
  method: string;
  reference: string | null;
  status: string;
  amountPoisha: number;
}

export interface LeaseStatementTemplateData {
  orgName: string;
  buildingName: string;
  unitLabel: string;
  tenantName: string;
  from: string;
  to: string;
  generatedAt: string;
  bills: LeaseStatementBillRow[];
  payments: LeaseStatementPaymentRow[];
  totals: {
    billedPoisha: number;
    paidPoisha: number;
    outstandingPoisha: number;
  };
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const BASE_STYLES = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #0f172a;
    background: #ffffff;
    padding: 28px;
    font-size: 13px;
    line-height: 1.45;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    border-bottom: 2px solid #e2e8f0;
    padding-bottom: 18px;
    margin-bottom: 22px;
  }
  .brand-title {
    font-size: 22px;
    font-weight: 800;
    color: #0284c7;
    letter-spacing: -0.4px;
  }
  .org-subtitle {
    font-size: 13px;
    font-weight: 600;
    color: #334155;
    margin-top: 2px;
  }
  .meta-right {
    text-align: right;
    color: #475569;
    font-size: 12px;
  }
  .doc-title {
    font-size: 16px;
    font-weight: 700;
    color: #0f172a;
  }
  .summary-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin-bottom: 22px;
  }
  .summary-card {
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 12px 14px;
    background: #f8fafc;
  }
  .summary-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #64748b;
  }
  .summary-value {
    font-size: 16px;
    font-weight: 700;
    color: #0f172a;
    margin-top: 4px;
  }
  h2 {
    font-size: 13px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #334155;
    margin: 18px 0 8px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 18px;
  }
  th, td {
    padding: 8px 10px;
    border-bottom: 1px solid #e2e8f0;
    text-align: left;
  }
  th {
    background: #f1f5f9;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: #475569;
  }
  td.num, th.num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  tr.totals td {
    font-weight: 700;
    background: #f8fafc;
    border-top: 2px solid #cbd5e1;
  }
  .empty-row {
    text-align: center;
    color: #64748b;
    padding: 16px;
  }
  .footer {
    margin-top: 24px;
    font-size: 11px;
    color: #64748b;
    border-top: 1px solid #e2e8f0;
    padding-top: 10px;
  }
`;

export function renderBuildingStatementHtml(data: BuildingStatementTemplateData): string {
  const rowsHtml =
    data.rows.length > 0
      ? data.rows
          .map(
            (row) => `
          <tr>
            <td>${escapeHtml(row.unitLabel)}</td>
            <td>${escapeHtml(row.tenantName)}</td>
            <td>${escapeHtml(row.billStatus)}</td>
            <td class="num">${escapeHtml(formatTaka(row.billedPoisha))}</td>
            <td class="num">${escapeHtml(formatTaka(row.collectedPoisha))}</td>
            <td class="num">${escapeHtml(formatTaka(row.outstandingPoisha))}</td>
          </tr>`,
          )
          .join('\n')
      : `<tr><td colspan="6" class="empty-row">No unit activity recorded for this period.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Building Statement - ${escapeHtml(data.buildingName)} (${escapeHtml(data.month)})</title>
  <style>${BASE_STYLES}</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand-title">BasaManager</div>
      <div class="org-subtitle">${escapeHtml(data.orgName)}</div>
      ${data.buildingAddress ? `<div class="org-subtitle">${escapeHtml(data.buildingAddress)}</div>` : ''}
    </div>
    <div class="meta-right">
      <div class="doc-title">Monthly Building Statement</div>
      <div>Building: ${escapeHtml(data.buildingName)}</div>
      <div>Period: ${escapeHtml(data.month)}</div>
      <div>Generated: ${escapeHtml(data.generatedAt)}</div>
    </div>
  </div>

  <div class="summary-grid">
    <div class="summary-card">
      <div class="summary-label">Total Billed</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totals.billedPoisha))}</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">Collected</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totals.collectedPoisha))}</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">Outstanding</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totals.outstandingPoisha))}</div>
    </div>
  </div>

  <h2>Unit Breakdown</h2>
  <table>
    <thead>
      <tr>
        <th>Unit</th>
        <th>Tenant</th>
        <th>Status</th>
        <th class="num">Billed</th>
        <th class="num">Collected</th>
        <th class="num">Outstanding</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
      <tr class="totals">
        <td colspan="3">Totals</td>
        <td class="num">${escapeHtml(formatTaka(data.totals.billedPoisha))}</td>
        <td class="num">${escapeHtml(formatTaka(data.totals.collectedPoisha))}</td>
        <td class="num">${escapeHtml(formatTaka(data.totals.outstandingPoisha))}</td>
      </tr>
    </tbody>
  </table>

  <div class="footer">Generated automatically by BasaManager. All amounts in BDT (৳).</div>
</body>
</html>`;
}

export function renderLeaseStatementHtml(data: LeaseStatementTemplateData): string {
  const billsHtml =
    data.bills.length > 0
      ? data.bills
          .map(
            (b) => `
          <tr>
            <td>${escapeHtml(b.periodMonth)}</td>
            <td>${escapeHtml(b.dueDate)}</td>
            <td>${escapeHtml(b.status)}</td>
            <td class="num">${escapeHtml(formatTaka(b.totalPoisha))}</td>
            <td class="num">${escapeHtml(formatTaka(b.paidPoisha))}</td>
            <td class="num">${escapeHtml(formatTaka(b.balancePoisha))}</td>
          </tr>`,
          )
          .join('\n')
      : `<tr><td colspan="6" class="empty-row">No bills recorded in this date range.</td></tr>`;

  const paymentsHtml =
    data.payments.length > 0
      ? data.payments
          .map(
            (p) => `
          <tr>
            <td>${escapeHtml(p.paidOn)}</td>
            <td>${escapeHtml(p.method)}</td>
            <td>${escapeHtml(p.reference ?? '—')}</td>
            <td>${escapeHtml(p.status)}</td>
            <td class="num">${escapeHtml(formatTaka(p.amountPoisha))}</td>
          </tr>`,
          )
          .join('\n')
      : `<tr><td colspan="5" class="empty-row">No confirmed payments recorded in this date range.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Lease Statement - ${escapeHtml(data.unitLabel)} (${escapeHtml(data.from)} to ${escapeHtml(data.to)})</title>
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
      <div class="doc-title">Lease Financial Statement</div>
      <div>From: ${escapeHtml(data.from)}</div>
      <div>To: ${escapeHtml(data.to)}</div>
      <div>Generated: ${escapeHtml(data.generatedAt)}</div>
    </div>
  </div>

  <div class="summary-grid">
    <div class="summary-card">
      <div class="summary-label">Total Billed</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totals.billedPoisha))}</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">Total Payments</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totals.paidPoisha))}</div>
    </div>
    <div class="summary-card">
      <div class="summary-label">Balance Due</div>
      <div class="summary-value">${escapeHtml(formatTaka(data.totals.outstandingPoisha))}</div>
    </div>
  </div>

  <h2>Bills</h2>
  <table>
    <thead>
      <tr>
        <th>Period</th>
        <th>Due Date</th>
        <th>Status</th>
        <th class="num">Total</th>
        <th class="num">Paid</th>
        <th class="num">Balance</th>
      </tr>
    </thead>
    <tbody>
      ${billsHtml}
    </tbody>
  </table>

  <h2>Payments</h2>
  <table>
    <thead>
      <tr>
        <th>Paid On</th>
        <th>Method</th>
        <th>Reference</th>
        <th>Status</th>
        <th class="num">Amount</th>
      </tr>
    </thead>
    <tbody>
      ${paymentsHtml}
    </tbody>
  </table>

  <div class="footer">Generated automatically by BasaManager. All amounts in BDT (৳).</div>
</body>
</html>`;
}
