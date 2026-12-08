import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { Prisma, type Db, type TenantCtx } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';
import * as emit from '../../realtime/emit';
import {
  BELOW_ZERO_LABEL,
  CREDIT_NOTE_DEPOSIT_APPLIED,
  CREDIT_NOTE_PRORATION,
  CREDIT_NOTE_REFUNDED,
  MoveOutService,
  depositSplit,
} from './moveout.service';

vi.mock('../../realtime/emit', () => ({
  leaveBuildingRooms: vi.fn().mockResolvedValue(undefined),
  leaveOrgRoom: vi.fn().mockResolvedValue(undefined),
}));

/**
 * Unit tests for the move-out planner and the end transaction with a mocked Tx (review 1, decision 1).
 * Money as in the integration fixture: rent 1,500,000, deposit 2,400,000, move-out 10 Feb 2027 (10/28).
 */
const ORG = '11111111-1111-4111-8111-111111111111';
const LEASE = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const MOVE_OUT = '2027-02-10';

const landlord: TenantCtx = { orgId: ORG, userId: USER, role: 'landlord' };

type Line = { id: string; kind: string; label: string; amountPoisha: bigint };
type BillRow = {
  id: string;
  periodMonth: Date;
  status: string;
  totalPoisha: bigint;
  paidPoisha: bigint;
  lines: Line[];
};

interface WorldOpts {
  status?: string;
  meter?: boolean;
  startDate?: string;
  charges?: Array<{ name: string; amountPoisha: bigint }>;
  bills?: BillRow[];
  deposit?: Array<{ kind: string; amountPoisha: bigint }>;
  credit?: bigint | null;
  priorReading?: number | null;
  tenants?: Array<{ membershipId: string; userId: string; otherLive?: string[] }>;
  /** Credit and open bills the allocation helper sees inside the end transaction. */
  creditInTx?: string;
  billsInTx?: Array<{ id: string; period_month: string; total_poisha: bigint; paid_poisha: bigint }>;
  pendingClaims?: number;
  inFlightIntents?: number;
}

let lineSeq = 0;
function bill(period: string, total: number, o: Partial<BillRow> & { extra?: Line[] } = {}): BillRow {
  const id = o.id ?? `bill-${period}`;
  return {
    id,
    periodMonth: new Date(`${period}T00:00:00.000Z`),
    status: o.status ?? 'issued',
    totalPoisha: BigInt(total),
    paidPoisha: o.paidPoisha ?? 0n,
    lines: o.lines ?? [
      { id: `line-${++lineSeq}`, kind: 'rent', label: 'Rent', amountPoisha: BigInt(total) },
      ...(o.extra ?? []),
    ],
  };
}

function makeTx(o: WorldOpts = {}) {
  const lease = {
    id: LEASE,
    orgId: ORG,
    status: o.status ?? 'active',
    startDate: new Date(`${o.startDate ?? '2026-01-01'}T00:00:00.000Z`),
    unitId: 'unit-1',
    monthlyRentPoisha: 1500000n,
    moveInReading: o.meter ? 1000 : null,
    charges: o.charges ?? [],
    unit: {
      id: 'unit-1',
      label: 'A1',
      buildingId: 'building-1',
      electricityMode: o.meter ? 'submeter' : 'none',
      building: { electricityRatePoisha: 900, dueDay: 10 },
    },
  };
  const executed: Array<{ sql: string; values: unknown[] }> = [];
  const queryRaw = vi.fn(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    if (sql.includes('FROM leases') && sql.includes('FOR UPDATE')) {
      return [{ id: LEASE, status: lease.status, start_date: lease.startDate }];
    }
    if (sql.includes('FROM credit_entries')) return [{ sum: o.creditInTx ?? '0' }];
    if (sql.includes('FROM bills')) return o.billsInTx ?? [];
    return [];
  });
  const tenants = o.tenants ?? [{ membershipId: 'mem-1', userId: 'tenant-1' }];
  const tx = {
    $queryRaw: queryRaw,
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      executed.push({ sql: strings.join('?'), values });
      return 1;
    }),
    lease: {
      findFirst: vi.fn().mockResolvedValue(lease),
      update: vi.fn().mockResolvedValue({}),
    },
    leaseTenant: {
      findFirst: vi.fn().mockResolvedValue({ leaseId: LEASE }),
      findMany: vi.fn(async (args: { where: { leaseId: unknown; membershipId?: string } }) => {
        if (args.where.membershipId === undefined) {
          return tenants.map((t) => ({ membershipId: t.membershipId, membership: { userId: t.userId } }));
        }
        const t = tenants.find((x) => x.membershipId === args.where.membershipId);
        return (t?.otherLive ?? []).map((b) => ({ lease: { unit: { buildingId: b } } }));
      }),
    },
    depositEntry: {
      findMany: vi.fn().mockResolvedValue(o.deposit ?? [{ kind: 'received', amountPoisha: 2400000n }]),
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    creditEntry: {
      aggregate: vi.fn().mockResolvedValue({ _sum: { amountPoisha: o.credit ?? null } }),
    },
    // #53: no pending claims or in-flight SSLCommerz intents unless a test sets them.
    payment: { count: vi.fn().mockResolvedValue(o.pendingClaims ?? 0) },
    paymentIntent: { count: vi.fn().mockResolvedValue(o.inFlightIntents ?? 0) },
    bill: {
      findMany: vi.fn().mockResolvedValue(o.bills ?? []),
      create: vi.fn().mockResolvedValue({ id: 'bill-new' }),
      update: vi.fn().mockResolvedValue({}),
    },
    billLine: {
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
    },
    meterReading: {
      findFirst: vi.fn().mockResolvedValue(o.priorReading == null ? null : { reading: o.priorReading }),
    },
    file: { create: vi.fn().mockResolvedValue({}) },
    membership: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    maintenanceRequest: { findMany: vi.fn().mockResolvedValue([{ id: 'req-1' }]) },
    outboxMessage: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
  };
  return { tx, executed };
}

function makeDb(...txs: Array<ReturnType<typeof makeTx>['tx']>) {
  let i = 0;
  const $tx = vi.fn(async (_ctx: TenantCtx, fn: (tx: unknown) => unknown) =>
    fn(txs[Math.min(i++, txs.length - 1)]),
  );
  return { db: { $tx } as unknown as Db, $tx };
}

const logger = { warn: vi.fn() } as unknown as import('pino').Logger;

function service(...txs: Array<ReturnType<typeof makeTx>['tx']>) {
  const { db, $tx } = makeDb(...txs);
  return { svc: new MoveOutService(db, { APP_ENV: 'test', STORAGE_DRIVER: 'local' }, logger), $tx };
}

async function apiError(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }
  throw new Error('expected an ApiError');
}

const paths = (e: ApiError) => (e.details ?? []).map((d) => d.path);

beforeEach(() => {
  clock.set('2027-02-05T06:00:00.000Z');
  vi.mocked(logger.warn).mockClear();
  vi.mocked(emit.leaveBuildingRooms).mockReset().mockResolvedValue(undefined);
  vi.mocked(emit.leaveOrgRoom).mockReset().mockResolvedValue(undefined);
});
afterEach(() => clock.reset());

describe('depositSplit', () => {
  it('applies min(held, dues), never negative, and refunds the rest', () => {
    expect(depositSplit(2400000, 735700)).toEqual({ applied: 735700, refunded: 1664300 });
    expect(depositSplit(1000000, 2035700)).toEqual({ applied: 1000000, refunded: 0 });
    expect(depositSplit(2400000, -264300)).toEqual({ applied: 0, refunded: 2400000 });
    expect(depositSplit(-5, 100)).toEqual({ applied: 0, refunded: 0 });
  });
});

describe('MoveOutService.previewSettlement', () => {
  it('Example 7: new final bill, Jan unpaid, refund 16,643 with the deposit split', async () => {
    const { tx } = makeTx({ bills: [bill('2027-01-01', 200000)] });
    const { svc } = service(tx);
    const s = await svc.previewSettlement(landlord, LEASE, MOVE_OUT);
    expect(s.finalBill).toEqual({
      billId: null,
      lines: [{ kind: 'rent', label: 'Rent', amountPoisha: 535700 }],
      totalPoisha: 535700,
    });
    expect(s).toEqual(
      expect.objectContaining({
        totalDuesPoisha: 735700,
        depositAppliedPoisha: 735700,
        depositRefundedPoisha: 1664300,
        settlementPoisha: 1664300,
        outcome: 'refund',
        leaseStatus: 'ended',
      }),
    );
  });

  it('404 when the lease is not in the org, 403 for a non-landlord', async () => {
    const { tx } = makeTx();
    tx.lease.findFirst.mockResolvedValueOnce(null);
    const { svc } = service(tx);
    expect((await apiError(svc.previewSettlement(landlord, LEASE, MOVE_OUT))).code).toBe(ErrorCode.NOT_FOUND);
    const e = await apiError(svc.previewSettlement({ ...landlord, role: 'caretaker' }, LEASE, MOVE_OUT));
    expect(e.code).toBe(ErrorCode.FORBIDDEN);
  });
});

describe('MoveOutService.buildPlan', () => {
  const plan = (tx: ReturnType<typeof makeTx>['tx'], date = MOVE_OUT, reading?: number) =>
    service(tx).svc.buildPlan(tx as never, ORG, LEASE, date, reading);

  it('404 when the lease is gone, 409 when it is not active or on notice', async () => {
    const gone = makeTx().tx;
    gone.lease.findFirst.mockResolvedValueOnce(null);
    expect((await apiError(plan(gone))).code).toBe(ErrorCode.NOT_FOUND);
    expect((await apiError(plan(makeTx({ status: 'ended' }).tx))).code).toBe(ErrorCode.CONFLICT);
  });

  it('400 moveOutDate: before the start, in a later month than today, before the latest bill', async () => {
    for (const [date, bills] of [
      ['2025-12-31', []],
      ['2027-03-01', []],
      ['2027-01-20', [bill('2027-02-01', 1500000)]],
    ] as const) {
      const e = await apiError(plan(makeTx({ bills: [...bills] }).tx, date));
      expect(e.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(paths(e)).toEqual(['moveOutDate']);
    }
  });

  it('submeter: the reading is required, must not be below the previous one, and bills the usage', async () => {
    expect(paths(await apiError(plan(makeTx({ meter: true }).tx)))).toEqual(['moveOutReading']);
    expect(paths(await apiError(plan(makeTx({ meter: true }).tx, MOVE_OUT, 900)))).toEqual([
      'moveOutReading',
    ]);
    const p = await plan(makeTx({ meter: true }).tx, MOVE_OUT, 1155);
    expect(p.settlement.finalBill!.lines).toContainEqual({
      kind: 'electricity',
      label: 'Electricity',
      amountPoisha: 139500,
    });
    expect(p.moveOutReading).toBe(1155);
  });

  it('a non-domain error from the reading lookup is not turned into a 400', async () => {
    const { tx } = makeTx({ meter: true });
    tx.meterReading.findFirst.mockRejectedValueOnce(new Error('db down'));
    await expect(plan(tx, MOVE_OUT, 1155)).rejects.toThrow('db down');
  });

  it('draft of the month: rewritten, its extras kept (a charge is a due, a discount lowers the bill)', async () => {
    const draft = bill('2027-02-01', 1500000, {
      status: 'draft',
      extra: [
        { id: 'x1', kind: 'adjustment', label: 'Repair', amountPoisha: 50000n },
        { id: 'x2', kind: 'adjustment', label: 'Goodwill', amountPoisha: -20000n },
      ],
    });
    const p = await plan(makeTx({ bills: [draft] }).tx);
    expect(p.finalBill.mode).toBe('rewrite');
    expect(p.settlement.finalBill!.billId).toBe(draft.id);
    expect(p.settlement.finalBill!.totalPoisha).toBe(535700 + 30000);
    expect(p.settlement.finalBill!.lines.map((l) => l.kind)).toEqual(['rent', 'adjustment', 'discount']);
    expect(p.settlement.totalDuesPoisha).toBe(565700);
  });

  it('a draft discount below zero: total 0 with a balancing line, the rest becomes credit, nothing applied', async () => {
    const draft = bill('2027-02-01', 700000, {
      status: 'draft',
      extra: [{ id: 'x1', kind: 'adjustment', label: 'Goodwill', amountPoisha: -800000n }],
    });
    const p = await plan(makeTx({ bills: [draft] }).tx);
    expect(p.settlement.finalBill!.totalPoisha).toBe(0);
    expect(p.settlement.finalBill!.lines).toContainEqual({
      kind: 'adjustment',
      label: BELOW_ZERO_LABEL,
      amountPoisha: 264300,
    });
    expect(p.finalBill).toEqual(expect.objectContaining({ status: 'paid', excessPoisha: 264300 }));
    expect(p.settlement).toEqual(
      expect.objectContaining({
        totalDuesPoisha: 0,
        creditPoisha: 264300,
        depositAppliedPoisha: 0,
        depositRefundedPoisha: 2400000,
        settlementPoisha: 2664300,
      }),
    );
  });

  it('issued month: proration adjustment lines for rent and each billed charge, not an earlier due', async () => {
    const feb = bill('2027-02-01', 1600000, {
      lines: [
        { id: 'l1', kind: 'rent', label: 'Rent', amountPoisha: 1500000n },
        { id: 'l2', kind: 'fixed_charge', label: 'Service', amountPoisha: 100000n },
      ],
    });
    const { tx } = makeTx({
      bills: [feb],
      charges: [
        { name: 'Service', amountPoisha: 100000n },
        { name: 'Gas', amountPoisha: 80000n }, // not on the bill: nothing to reduce
      ],
    });
    const p = await plan(tx);
    expect(p.finalBill.mode).toBe('adjust');
    const added = p.finalBill.mode === 'adjust' ? p.finalBill.added : [];
    expect(added.map((l) => [l.label, l.amountPoisha])).toEqual([
      ['Move-out proration: Rent', -964300],
      ['Move-out proration: Service', -64300],
    ]);
    expect(p.settlement.unpaidBills).toEqual([]);
    expect(p.settlement.finalBill!.totalPoisha).toBe(571400);
    expect(p.settlement.totalDuesPoisha).toBe(571400);
  });

  it('issued month: a renamed charge matches an unmatched line of the same amount; no match warns, never overcharges', async () => {
    const feb = bill('2027-02-01', 1680000, {
      lines: [
        { id: 'l1', kind: 'rent', label: 'Rent', amountPoisha: 1500000n },
        { id: 'l2', kind: 'fixed_charge', label: 'Service charge (old name)', amountPoisha: 100000n },
        { id: 'l3', kind: 'fixed_charge', label: 'Water', amountPoisha: 80000n },
      ],
    });
    const { tx } = makeTx({
      bills: [feb],
      charges: [
        { name: 'Water', amountPoisha: 80000n }, // matched by label
        { name: 'Service', amountPoisha: 100000n }, // renamed: matched by amount
        { name: 'Gas', amountPoisha: 50000n }, // on no line: warning
      ],
    });
    const p = await plan(tx);
    const added = p.finalBill.mode === 'adjust' ? p.finalBill.added : [];
    expect(added.map((l) => [l.label, l.amountPoisha])).toEqual([
      ['Move-out proration: Rent', -964300],
      ['Move-out proration: Water', -51400], // 80,000 x 10/28 = 28,571 -> 28,600
      ['Move-out proration: Service charge (old name)', -64300],
    ]);
    expect(p.settlement.warnings).toEqual([expect.stringContaining('"Gas"')]);
    expect(p.settlement.finalBill!.totalPoisha).toBe(1680000 - 964300 - 51400 - 64300);
  });

  it('409 when a draft of an earlier month is still open (issue or void it first)', async () => {
    const e = await apiError(
      plan(
        makeTx({ bills: [bill('2027-01-01', 1500000, { status: 'draft' }), bill('2027-02-01', 1500000)] }).tx,
      ),
    );
    expect(e.code).toBe(ErrorCode.CONFLICT);
    expect(e.message).toMatch(/draft bills of earlier months/);
  });

  it('#53: 409 while a payment claim is pending or an SSLCommerz intent is in flight', async () => {
    for (const o of [{ pendingClaims: 1 }, { inFlightIntents: 2 }]) {
      const { tx } = makeTx(o);
      const e = await apiError(plan(tx));
      expect(e.code).toBe(ErrorCode.CONFLICT);
      expect(e.message).toBe('Resolve pending payment claims and online payments first');
      expect(tx.payment.count).toHaveBeenCalledWith({
        where: { orgId: expect.any(String), leaseId: LEASE, status: 'pending_claim' },
      });
      expect(tx.paymentIntent.count).toHaveBeenCalledWith({
        where: { orgId: expect.any(String), leaseId: LEASE, status: 'initiated' },
      });
    }
  });

  it('creditRefunded = refund - deposit refunded; no warnings by default', async () => {
    const p = await plan(makeTx({ credit: 300000n }).tx);
    expect(p.settlement.warnings).toEqual([]);
    expect(p.settlement.depositRefundedPoisha).toBe(2400000 - 535700);
    expect(p.settlement.creditRefundedPoisha).toBe(300000);
  });

  it('issued month on a submeter unit: electricity from the month reading (readings up to the month)', async () => {
    const { tx } = makeTx({ meter: true, bills: [bill('2027-02-01', 1500000)], priorReading: 1100 });
    const p = await plan(tx, MOVE_OUT, 1155);
    const lt = tx.meterReading.findFirst.mock.calls[0]![0].where.periodMonth.lt as Date;
    expect(lt.toISOString().slice(0, 10)).toBe('2027-03-01');
    expect(p.settlement.finalBill!.lines).toContainEqual({
      kind: 'electricity',
      label: 'Electricity (move-out reading)',
      amountPoisha: 55 * 900,
    });
  });

  it('issued and paid: the excess over the new total becomes credit and is refunded', async () => {
    const feb = bill('2027-02-01', 1500000, { status: 'paid', paidPoisha: 1500000n });
    const p = await plan(makeTx({ bills: [feb] }).tx);
    expect(p.finalBill).toEqual(
      expect.objectContaining({ mode: 'adjust', paidPoisha: 535700, excessPoisha: 964300, status: 'paid' }),
    );
    expect(p.settlement).toEqual(
      expect.objectContaining({ totalDuesPoisha: 0, creditPoisha: 964300, refundPoisha: 3364300 }),
    );
  });

  it('a void bill for the month: no final bill, only the earlier dues count', async () => {
    const p = await plan(
      makeTx({
        bills: [bill('2027-01-01', 200000), bill('2027-02-01', 1500000, { status: 'void' })],
        credit: 100000n,
      }).tx,
    );
    expect(p.finalBill.mode).toBe('none');
    expect(p.settlement.finalBill).toBeNull();
    expect(p.settlement.totalDuesPoisha).toBe(200000);
    expect(p.settlement.settlementPoisha).toBe(2400000 - 200000 + 100000);
  });

  it('dues above the deposit: tenant owes and the lease ends with dues; deposit entries net out', async () => {
    const p = await plan(
      makeTx({
        bills: [bill('2027-01-01', 1500000)],
        deposit: [
          { kind: 'received', amountPoisha: 1200000n },
          { kind: 'refunded', amountPoisha: 200000n },
        ],
      }).tx,
    );
    expect(p.settlement).toEqual(
      expect.objectContaining({
        depositHeldPoisha: 1000000,
        amountOwedPoisha: 1035700,
        outcome: 'tenant_owes',
        leaseStatus: 'ended_with_dues',
      }),
    );
  });

  it('a lease that started in the move-out month is prorated over the days lived', async () => {
    const p = await plan(makeTx({ startDate: '2027-02-03' }).tx);
    // 3..10 Feb = 8 days of 28
    expect(p.settlement.finalBill!.totalPoisha).toBe(428600);
  });
});

describe('MoveOutService.endLease', () => {
  it('create mode: issues the bill, writes deposit + credit rows, settles bills, removes tenants', async () => {
    const { tx, executed } = makeTx({
      bills: [bill('2027-01-01', 200000)],
      tenants: [
        { membershipId: 'mem-1', userId: 'tenant-1' },
        { membershipId: 'mem-2', userId: 'tenant-2', otherLive: ['building-1'] },
      ],
      creditInTx: '735700',
      billsInTx: [
        { id: 'bill-2027-01-01', period_month: '2027-01-01', total_poisha: 200000n, paid_poisha: 0n },
        { id: 'bill-new', period_month: '2027-02-01', total_poisha: 535700n, paid_poisha: 0n },
      ],
    });
    const { svc } = service(tx);
    const res = await svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT });

    expect(res.status).toBe('ended');
    expect(res.settlement.finalBill!.billId).toBe('bill-new');
    expect(tx.bill.create.mock.calls[0]![0].data).toEqual(
      expect.objectContaining({ status: 'issued', totalPoisha: 535700n }),
    );
    expect(tx.depositEntry.createMany.mock.calls[0]![0].data.map((d: { kind: string }) => d.kind)).toEqual([
      'applied_to_dues',
      'refunded',
    ]);
    // deposit -> credit, then applied to Jan and Feb
    expect(executed.map((e) => e.values[3])).toEqual(['overpayment', 'applied', 'applied']);
    expect(executed[0]!.values[5]).toBe(CREDIT_NOTE_DEPOSIT_APPLIED);
    expect(tx.bill.update).toHaveBeenCalledTimes(2);
    // mem-2 lives on in the same building: keeps membership and rooms
    expect(tx.membership.updateMany).toHaveBeenCalledTimes(1);
    expect(emit.leaveBuildingRooms).toHaveBeenCalledWith('tenant-1', ['building-1'], ['req-1']);
    expect(emit.leaveOrgRoom).toHaveBeenCalledWith('tenant-1', ORG);
    const outbox = tx.outboxMessage.createMany.mock.calls[0]![0].data;
    expect(outbox[0].payload.link).toBe('/account');
  });

  it('a realtime failure after the commit is logged; the end still succeeds', async () => {
    const { tx } = makeTx();
    vi.mocked(emit.leaveBuildingRooms).mockRejectedValueOnce(new Error('redis down'));
    const { svc } = service(tx);
    const res = await svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT });
    expect(res.leaseId).toBe(LEASE);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('a bill created concurrently (P2002) re-plans once, as a rewrite of that bill', async () => {
    const first = makeTx().tx;
    first.bill.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }),
    );
    const second = makeTx({ bills: [bill('2027-02-01', 1500000, { status: 'draft', id: 'bill-draft' })] }).tx;
    const { svc, $tx } = service(first, second);
    const res = await svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT });
    expect($tx).toHaveBeenCalledTimes(2);
    expect(res.settlement.finalBill!.billId).toBe('bill-draft');
    expect(second.billLine.update).toHaveBeenCalled();
    expect(second.bill.update.mock.calls[0]![0].data).toEqual(
      expect.objectContaining({ status: 'issued', totalPoisha: 535700n }),
    );
  });

  it('other create errors are not retried', async () => {
    const { tx } = makeTx();
    tx.bill.create.mockRejectedValueOnce(new Error('boom'));
    const { svc, $tx } = service(tx);
    await expect(svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT })).rejects.toThrow('boom');
    expect($tx).toHaveBeenCalledTimes(1);
  });

  it('rewrite of a draft: recomputed lines updated or added, stale ones zeroed', async () => {
    const draft = bill('2027-02-01', 1700000, {
      status: 'draft',
      lines: [
        { id: 'r1', kind: 'rent', label: 'Rent', amountPoisha: 1500000n },
        { id: 'e1', kind: 'electricity', label: 'Electricity', amountPoisha: 200000n },
      ],
    });
    const { tx } = makeTx({ bills: [draft], charges: [{ name: 'Service', amountPoisha: 100000n }] });
    const { svc } = service(tx);
    await svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT });
    expect(tx.billLine.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: expect.objectContaining({ amountPoisha: 535700n }),
      }),
    );
    expect(tx.billLine.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ label: 'Service', amountPoisha: 35700n }) }),
    );
    expect(tx.billLine.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { amountPoisha: 0n } });
  });

  it('adjust of a paid bill: lines added, paid lowered, the excess becomes credit and the leftover is refunded', async () => {
    const feb = bill('2027-02-01', 1500000, { status: 'paid', paidPoisha: 1500000n });
    const { tx, executed } = makeTx({ bills: [feb], creditInTx: '964300' });
    const { svc } = service(tx);
    const res = await svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT });
    expect(res.settlement.finalBill!.billId).toBe(feb.id);
    expect(tx.bill.update.mock.calls[0]![0].data).toEqual({
      totalPoisha: 535700n,
      paidPoisha: 535700n,
      status: 'paid',
    });
    expect(tx.billLine.createMany.mock.calls[0]![0].data[0]).toEqual(
      expect.objectContaining({ kind: 'adjustment', amountPoisha: -964300n, createdBy: USER }),
    );
    expect(executed.map((e) => [e.values[3], e.values[2], e.values[5]])).toEqual([
      ['overpayment', 964300n, CREDIT_NOTE_PRORATION],
      ['reversed', -964300n, CREDIT_NOTE_REFUNDED],
    ]);
    // the whole deposit is refunded, nothing applied
    expect(tx.depositEntry.createMany.mock.calls[0]![0].data).toEqual([
      expect.objectContaining({ kind: 'refunded', amountPoisha: 2400000n }),
    ]);
  });

  it('a void month bill: nothing is written for it, and no deposit or credit rows when nothing is held', async () => {
    const { tx, executed } = makeTx({
      bills: [bill('2027-02-01', 1500000, { status: 'void' })],
      deposit: [],
    });
    const { svc } = service(tx);
    const res = await svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT });
    expect(res.settlement.finalBill).toBeNull();
    expect(tx.bill.create).not.toHaveBeenCalled();
    expect(tx.bill.update).not.toHaveBeenCalled();
    expect(tx.depositEntry.createMany).not.toHaveBeenCalled();
    expect(executed).toEqual([]);
  });

  it('403 for a non-landlord, before anything is planned', async () => {
    const { tx } = makeTx();
    const { svc } = service(tx);
    const e = await apiError(svc.endLease({ ...landlord, role: 'tenant' }, LEASE, { moveOutDate: MOVE_OUT }));
    expect(e.code).toBe(ErrorCode.FORBIDDEN);
    expect(tx.lease.findFirst).not.toHaveBeenCalled();
  });

  it('404 when the lease row cannot be locked', async () => {
    const { tx } = makeTx();
    tx.$queryRaw.mockResolvedValueOnce([]);
    const { svc } = service(tx);
    expect((await apiError(svc.endLease(landlord, LEASE, { moveOutDate: MOVE_OUT }))).code).toBe(
      ErrorCode.NOT_FOUND,
    );
  });
});

describe('MoveOutService.giveNotice', () => {
  const notice = (ctx: TenantCtx, tx: ReturnType<typeof makeTx>['tx'], moveOutDate = '2027-02-20') =>
    service(tx).svc.giveNotice(ctx, LEASE, { moveOutDate });

  it('landlord or a tenant on the lease: the lease goes on notice', async () => {
    const { tx } = makeTx();
    expect(await notice(landlord, tx)).toEqual({
      id: LEASE,
      status: 'notice',
      noticeDate: '2027-02-05',
      moveOutDate: '2027-02-20',
    });
    const t = makeTx().tx;
    await notice({ ...landlord, role: 'tenant' }, t);
    expect(t.lease.update).toHaveBeenCalled();
  });

  it('404 for a tenant not on the lease, 403 for a caretaker', async () => {
    const { tx } = makeTx();
    tx.leaseTenant.findFirst.mockResolvedValueOnce(null);
    expect((await apiError(notice({ ...landlord, role: 'tenant' }, tx))).code).toBe(ErrorCode.NOT_FOUND);
    expect((await apiError(notice({ ...landlord, role: 'caretaker' }, makeTx().tx))).code).toBe(
      ErrorCode.FORBIDDEN,
    );
  });

  it('400 for a past date or one before the start, 409 when not active', async () => {
    expect(paths(await apiError(notice(landlord, makeTx().tx, '2027-02-01')))).toEqual(['moveOutDate']);
    expect(
      paths(await apiError(notice(landlord, makeTx({ startDate: '2027-03-01' }).tx, '2027-02-20'))),
    ).toEqual(['moveOutDate']);
    expect((await apiError(notice(landlord, makeTx({ status: 'notice' }).tx))).code).toBe(ErrorCode.CONFLICT);
  });
});
