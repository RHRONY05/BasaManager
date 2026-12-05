import { describe, it, expect } from 'vitest';
import { computeMoveOutSettlement } from './index';

/**
 * Interface under test (defined by the test-designer, V15 "Notes for the implementer"):
 *
 *   computeMoveOutSettlement(input: {
 *     periodMonth: string;                 // 'YYYY-MM-01': the month of the final bill (the month of moveOutDate)
 *     moveOutDate: string;                 // 'YYYY-MM-DD' Asia/Dhaka, inclusive last day; must fall in periodMonth
 *     moveInDate?: string;                 // only when the lease itself started inside periodMonth
 *     monthlyRentPoisha: number;
 *     fixedCharges: { name: string; amountPoisha: number }[];
 *     electricityPoisha?: number;          // final-month electricity, already computed, never prorated (default 0)
 *     depositPoisha: number;               // deposit held
 *     unpaidBalancesPoisha: number[];      // balances of the already-issued unpaid bills (NOT the final bill)
 *     creditPoisha: number;
 *   }): {
 *     finalBill: { lines: { kind: 'rent' | 'fixed_charge' | 'electricity'; label: string; amountPoisha: number }[];
 *                  totalPoisha: number };
 *     totalDuesPoisha: number;             // Σ unpaid + finalBill.totalPoisha
 *     settlementPoisha: number;            // Rule 7: deposit - totalDues + credit
 *     refundPoisha: number;                // max(settlement, 0)
 *     amountOwedPoisha: number;            // max(-settlement, 0)
 *     outcome: 'refund' | 'tenant_owes' | 'even';
 *     leaseStatus: 'ended' | 'ended_with_dues';
 *   }
 * Pure: no clock, integer poisha. Domain errors are thrown as objects with a string `code`.
 */
const taka = (n: number): number => n * 100;
const codeOf = (code: string) => expect.objectContaining({ code });

const base = {
  periodMonth: '2027-02-01',
  moveOutDate: '2027-02-10',
  monthlyRentPoisha: taka(15000),
  fixedCharges: [] as { name: string; amountPoisha: number }[],
  depositPoisha: taka(24000),
  unpaidBalancesPoisha: [] as number[],
  creditPoisha: 0,
};

describe('computeMoveOutSettlement (Rule 7 + Rule 2b composed)', () => {
  it('Example 7: deposit 24,000, unpaid Jan 2,000, final Feb bill 5,357 (rent 15,000, out 10 Feb) -> refund 16,643', () => {
    const r = computeMoveOutSettlement({ ...base, unpaidBalancesPoisha: [taka(2000)] });
    expect(r.finalBill.lines).toEqual([expect.objectContaining({ kind: 'rent', amountPoisha: taka(5357) })]);
    expect(r.finalBill.totalPoisha).toBe(taka(5357));
    expect(r.totalDuesPoisha).toBe(taka(7357));
    expect(r.settlementPoisha).toBe(taka(16643));
    expect(r.refundPoisha).toBe(taka(16643));
    expect(r.amountOwedPoisha).toBe(0);
    expect(r.outcome).toBe('refund');
    expect(r.leaseStatus).toBe('ended');
  });

  it('prorates every fixed charge too (2b: out 10 Feb, D=28 -> 10/28), one line per charge', () => {
    const r = computeMoveOutSettlement({
      ...base,
      fixedCharges: [
        { name: 'Service', amountPoisha: taka(1000) }, // 357.14 -> 357
        { name: 'Gas', amountPoisha: taka(800) }, // 285.71 -> 286
      ],
    });
    expect(r.finalBill.lines.map((l) => [l.kind, l.label, l.amountPoisha])).toEqual([
      ['rent', expect.any(String), taka(5357)],
      ['fixed_charge', 'Service', taka(357)],
      ['fixed_charge', 'Gas', taka(286)],
    ]);
    expect(r.finalBill.totalPoisha).toBe(taka(5357 + 357 + 286));
  });

  it('electricity is added as-is, never prorated', () => {
    const r = computeMoveOutSettlement({ ...base, electricityPoisha: 139_500 });
    const el = r.finalBill.lines.find((l) => l.kind === 'electricity');
    expect(el?.amountPoisha).toBe(139_500);
    expect(r.finalBill.totalPoisha).toBe(taka(5357) + 139_500);
    expect(r.settlementPoisha).toBe(taka(24000) - taka(5357) - 139_500);
  });

  it('no electricity line when electricityPoisha is 0 or omitted', () => {
    expect(computeMoveOutSettlement(base).finalBill.lines.some((l) => l.kind === 'electricity')).toBe(false);
    expect(
      computeMoveOutSettlement({ ...base, electricityPoisha: 0 }).finalBill.lines.some(
        (l) => l.kind === 'electricity',
      ),
    ).toBe(false);
  });

  it('move-out on the last day of the month bills the full month (factor 1)', () => {
    const r = computeMoveOutSettlement({ ...base, moveOutDate: '2027-02-28' });
    expect(r.finalBill.totalPoisha).toBe(taka(15000));
  });

  it('leap February: out 29 Feb 2028 is a full month; out 10 Feb 2028 is 10/29 -> 5,172', () => {
    const full = computeMoveOutSettlement({
      ...base,
      periodMonth: '2028-02-01',
      moveOutDate: '2028-02-29',
    });
    expect(full.finalBill.totalPoisha).toBe(taka(15000));
    const part = computeMoveOutSettlement({
      ...base,
      periodMonth: '2028-02-01',
      moveOutDate: '2028-02-10',
    });
    expect(part.finalBill.totalPoisha).toBe(taka(5172)); // 15,000 * 10/29 = 5,172.41
  });

  it('move-out on day 1 bills exactly one day (1/30 of 12,000 in November = 400)', () => {
    const r = computeMoveOutSettlement({
      ...base,
      periodMonth: '2026-11-01',
      moveOutDate: '2026-11-01',
      monthlyRentPoisha: taka(12000),
    });
    expect(r.finalBill.totalPoisha).toBe(taka(400));
  });

  it('move-in and move-out in the same month: only the days lived (18 -> 25 Nov = 8/30 of 12,000 = 3,200)', () => {
    const r = computeMoveOutSettlement({
      ...base,
      periodMonth: '2026-11-01',
      moveInDate: '2026-11-18',
      moveOutDate: '2026-11-25',
      monthlyRentPoisha: taka(12000),
    });
    expect(r.finalBill.totalPoisha).toBe(taka(3200));
  });

  it('credit is added to the settlement (Rule 7: deposit - dues + credit)', () => {
    const r = computeMoveOutSettlement({
      ...base,
      unpaidBalancesPoisha: [taka(2000)],
      creditPoisha: taka(1000),
    });
    expect(r.settlementPoisha).toBe(taka(24000) - taka(7357) + taka(1000));
  });

  it('dues larger than the deposit: tenant owes, lease ends ended_with_dues, nothing to refund', () => {
    const r = computeMoveOutSettlement({
      ...base,
      depositPoisha: taka(10000),
      unpaidBalancesPoisha: [taka(15000)],
    });
    // 10,000 - (15,000 + 5,357) = -10,357
    expect(r.settlementPoisha).toBe(-taka(10357));
    expect(r.amountOwedPoisha).toBe(taka(10357));
    expect(r.refundPoisha).toBe(0);
    expect(r.outcome).toBe('tenant_owes');
    expect(r.leaseStatus).toBe('ended_with_dues');
  });

  it('exactly zero: even, lease ended, no refund and nothing owed', () => {
    const r = computeMoveOutSettlement({
      ...base,
      depositPoisha: taka(5357),
      unpaidBalancesPoisha: [],
    });
    expect(r.settlementPoisha).toBe(0);
    expect(r.outcome).toBe('even');
    expect(r.leaseStatus).toBe('ended');
    expect(r.refundPoisha).toBe(0);
    expect(r.amountOwedPoisha).toBe(0);
  });

  it('zero deposit and no dues beyond the final bill: tenant owes the final bill', () => {
    const r = computeMoveOutSettlement({ ...base, depositPoisha: 0 });
    expect(r.settlementPoisha).toBe(-taka(5357));
    expect(r.leaseStatus).toBe('ended_with_dues');
  });

  it('stays integer poisha and whole taka on prorated lines', () => {
    const r = computeMoveOutSettlement({
      ...base,
      monthlyRentPoisha: taka(13333),
      fixedCharges: [{ name: 'Water', amountPoisha: taka(777) }],
      moveOutDate: '2027-02-13',
    });
    for (const l of r.finalBill.lines) {
      expect(Number.isInteger(l.amountPoisha)).toBe(true);
      expect(l.amountPoisha % 100).toBe(0);
    }
    expect(r.finalBill.totalPoisha).toBe(r.finalBill.lines.reduce((s, l) => s + l.amountPoisha, 0));
    expect(Number.isInteger(r.settlementPoisha)).toBe(true);
  });

  it('does not mutate its input', () => {
    const input = {
      ...base,
      unpaidBalancesPoisha: [taka(2000)],
      fixedCharges: [{ name: 'S', amountPoisha: 1 }],
    };
    const copy = JSON.parse(JSON.stringify(input));
    computeMoveOutSettlement(input);
    expect(input).toEqual(copy);
  });

  it('VALIDATION_FAILED when moveOutDate is not inside periodMonth', () => {
    expect(() => computeMoveOutSettlement({ ...base, moveOutDate: '2027-03-01' })).toThrowError(
      codeOf('VALIDATION_FAILED'),
    );
    expect(() => computeMoveOutSettlement({ ...base, moveOutDate: '2027-01-31' })).toThrowError(
      codeOf('VALIDATION_FAILED'),
    );
  });

  it('VALIDATION_FAILED for non-integer or negative money', () => {
    expect(() => computeMoveOutSettlement({ ...base, depositPoisha: -1 })).toThrowError(
      codeOf('VALIDATION_FAILED'),
    );
    expect(() => computeMoveOutSettlement({ ...base, creditPoisha: 10.5 })).toThrowError(
      codeOf('VALIDATION_FAILED'),
    );
    expect(() => computeMoveOutSettlement({ ...base, unpaidBalancesPoisha: [-100] })).toThrowError(
      codeOf('VALIDATION_FAILED'),
    );
  });
});
