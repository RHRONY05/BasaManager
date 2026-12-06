import { describe, expect, it } from 'vitest';
import { renderSettlementHtml, type SettlementTemplateData } from './settlement.template.js';

const base: SettlementTemplateData = {
  orgName: 'Alpha <Estates>',
  buildingName: 'Villa A',
  unitLabel: 'A1',
  tenantName: 'Nadia Islam',
  moveOutDate: '2027-02-10',
  generatedAt: '2027-02-10',
  finalBill: { lines: [{ kind: 'rent', label: 'Rent', amountPoisha: 535_700 }], totalPoisha: 535_700 },
  unpaidBills: [{ periodMonth: '2027-01-01', balancePoisha: 200_000 }],
  totalDuesPoisha: 735_700,
  depositHeldPoisha: 2_400_000,
  creditPoisha: 0,
  depositAppliedPoisha: 735_700,
  depositRefundedPoisha: 1_664_300,
  settlementPoisha: 1_664_300,
  refundPoisha: 1_664_300,
  amountOwedPoisha: 0,
  outcome: 'refund',
};

describe('Settlement PDF template', () => {
  it('renders the Rule 7 breakdown for a refund and escapes names', () => {
    const html = renderSettlementHtml(base);
    expect(html).toContain('Move-out Settlement');
    expect(html).toContain('Alpha &lt;Estates&gt;');
    expect(html).toContain('Refund due to tenant');
    expect(html).toContain('৳16,643.00');
    expect(html).toContain('৳7,357.00');
    expect(html).toContain('2027-01');
  });

  it('shows the amount owed when the dues exceed the deposit', () => {
    const html = renderSettlementHtml({
      ...base,
      depositHeldPoisha: 1_000_000,
      depositAppliedPoisha: 1_000_000,
      depositRefundedPoisha: 0,
      settlementPoisha: -1_035_700,
      refundPoisha: 0,
      amountOwedPoisha: 1_035_700,
      outcome: 'tenant_owes',
    });
    expect(html).toContain('Amount owed by tenant');
    expect(html).toContain('৳10,357.00');
  });

  it('explains a move-out month without a final bill (voided bill)', () => {
    const html = renderSettlementHtml({ ...base, finalBill: null });
    expect(html).toContain('No final bill for the move-out month');
  });

  it('shows a "Credit refunded" row only when lease credit is paid back', () => {
    expect(renderSettlementHtml(base)).not.toContain('Credit refunded');
    const html = renderSettlementHtml({
      ...base,
      creditPoisha: 964_300,
      creditRefundedPoisha: 964_300,
      settlementPoisha: 2_628_600,
      refundPoisha: 2_628_600,
    });
    expect(html).toContain('Credit refunded');
    expect(html).toContain('৳9,643.00');
  });
});
