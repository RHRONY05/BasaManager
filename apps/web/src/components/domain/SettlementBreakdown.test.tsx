import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { LeaseSettlement } from '@bm/shared/api/leases';
import { SettlementBreakdown } from './SettlementBreakdown';

// Example 7 (07-BILLING): deposit 24,000, unpaid Jan 2,000, final Feb bill 5,357 -> refund 16,643.
const refund: LeaseSettlement = {
  moveOutDate: '2027-02-15',
  finalBill: {
    billId: null,
    lines: [{ kind: 'rent', label: 'Rent (15/28 days)', amountPoisha: 535700 }],
    totalPoisha: 535700,
  },
  unpaidBills: [
    { billId: '11111111-1111-4111-8111-111111111111', periodMonth: '2027-01-01', balancePoisha: 200000 },
  ],
  totalDuesPoisha: 735700,
  depositHeldPoisha: 2400000,
  creditPoisha: 0,
  depositAppliedPoisha: 735700,
  depositRefundedPoisha: 1664300,
  creditRefundedPoisha: 0,
  settlementPoisha: 1664300,
  refundPoisha: 1664300,
  amountOwedPoisha: 0,
  outcome: 'refund',
  leaseStatus: 'ended',
  warnings: [],
};

describe('SettlementBreakdown', () => {
  it('shows the Rule 7 numbers and the refund', () => {
    render(<SettlementBreakdown settlement={refund} />);
    expect(screen.getByTestId('settlement-final-total')).toHaveTextContent('৳5,357');
    expect(screen.getByTestId('settlement-total-dues')).toHaveTextContent('৳7,357');
    expect(screen.getByTestId('settlement-deposit')).toHaveTextContent('৳24,000');
    expect(screen.getByText('Refund to tenant')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-outcome-amount')).toHaveTextContent('৳16,643');
    expect(screen.getByText('Deposit applied to dues')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-deposit-applied')).toHaveTextContent('৳7,357');
    expect(screen.getByText('Deposit refunded')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-deposit-refunded')).toHaveTextContent('৳16,643');
    expect(screen.queryByTestId('settlement-credit-refunded')).toBeNull();
    expect(screen.queryByTestId('settlement-warnings')).toBeNull();
  });

  it('shows the credit refunded row and the warnings when there are some', () => {
    render(
      <SettlementBreakdown
        settlement={{
          ...refund,
          creditPoisha: 964300,
          creditRefundedPoisha: 964300,
          refundPoisha: 2628600,
          settlementPoisha: 2628600,
          warnings: [
            'The charge "Gas" is not on the issued bill of the move-out month, so it was not prorated.',
          ],
        }}
      />,
    );
    expect(screen.getByText('Credit refunded')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-credit-refunded')).toHaveTextContent('৳9,643');
    expect(screen.getByText('Check before ending')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-warnings')).toHaveTextContent('"Gas"');
  });

  it('shows what the tenant still owes when dues exceed the deposit', () => {
    render(
      <SettlementBreakdown
        settlement={{
          ...refund,
          depositHeldPoisha: 500000,
          depositAppliedPoisha: 500000,
          depositRefundedPoisha: 0,
          settlementPoisha: -1235700,
          refundPoisha: 0,
          amountOwedPoisha: 1235700,
          outcome: 'tenant_owes',
          leaseStatus: 'ended_with_dues',
        }}
      />,
    );
    expect(screen.getByText('Tenant still owes')).toBeInTheDocument();
    expect(screen.getByTestId('settlement-outcome-amount')).toHaveTextContent('৳12,357');
  });
});
