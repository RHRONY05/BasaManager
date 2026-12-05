import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  renderBuildingStatementHtml,
  renderLeaseStatementHtml,
} from './statement.template.js';

describe('Statement PDF templates', () => {
  it('escapes HTML special characters safely', () => {
    expect(escapeHtml('<script>alert("x")</script> & \'test\'')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;test&#39;',
    );
  });

  it('renders a building monthly statement with unit rows and formatted BDT totals', () => {
    const html = renderBuildingStatementHtml({
      orgName: 'Alpha Estates',
      buildingName: 'Villa <A>',
      buildingAddress: 'Road 12, Dhanmondi',
      month: '2026-02',
      generatedAt: '2026-03-01',
      rows: [
        {
          unitLabel: '1A',
          tenantName: 'Tariq Ahmed',
          billedPoisha: 1_500_000,
          collectedPoisha: 1_000_000,
          outstandingPoisha: 500_000,
          billStatus: 'partially_paid',
        },
      ],
      totals: {
        billedPoisha: 1_500_000,
        collectedPoisha: 1_000_000,
        outstandingPoisha: 500_000,
      },
    });

    expect(html).toContain('Monthly Building Statement');
    expect(html).toContain('Alpha Estates');
    expect(html).toContain('Villa &lt;A&gt;');
    expect(html).toContain('2026-02');
    expect(html).toContain('1A');
    expect(html).toContain('Tariq Ahmed');
    expect(html).toContain('৳15,000.00');
    expect(html).toContain('৳10,000.00');
    expect(html).toContain('৳5,000.00');
  });

  it('renders a lease date-range statement with bills, payments, and empty fallbacks', () => {
    const html = renderLeaseStatementHtml({
      orgName: 'Alpha Estates',
      buildingName: 'Villa A',
      unitLabel: '2B',
      tenantName: 'Nadia Islam',
      from: '2026-01-01',
      to: '2026-02-28',
      generatedAt: '2026-03-05',
      bills: [
        {
          periodMonth: '2026-02',
          dueDate: '2026-02-10',
          status: 'paid',
          totalPoisha: 1_200_000,
          paidPoisha: 1_200_000,
          balancePoisha: 0,
        },
      ],
      payments: [
        {
          paidOn: '2026-02-08',
          method: 'bkash',
          reference: 'TRX-888',
          status: 'confirmed',
          amountPoisha: 1_200_000,
        },
      ],
      totals: {
        billedPoisha: 1_200_000,
        paidPoisha: 1_200_000,
        outstandingPoisha: 0,
      },
    });

    expect(html).toContain('Lease Financial Statement');
    expect(html).toContain('2026-01-01');
    expect(html).toContain('2026-02-28');
    expect(html).toContain('TRX-888');
    expect(html).toContain('৳12,000.00');

    const emptyHtml = renderLeaseStatementHtml({
      orgName: 'Alpha Estates',
      buildingName: 'Villa A',
      unitLabel: '2B',
      tenantName: 'Nadia Islam',
      from: '2026-01-01',
      to: '2026-01-31',
      generatedAt: '2026-02-01',
      bills: [],
      payments: [],
      totals: { billedPoisha: 0, paidPoisha: 0, outstandingPoisha: 0 },
    });
    expect(emptyHtml).toContain('No bills recorded in this date range.');
    expect(emptyHtml).toContain('No confirmed payments recorded in this date range.');
  });
});
