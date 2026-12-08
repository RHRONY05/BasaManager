import type { Tx } from '../../config/db.js';
import { clock, getDhakaDateString } from '../../lib/clock.js';
import { allocatePayment } from '@bm/domain';
import { formatMoney } from '@bm/shared/money';
import { ApiError } from '../../lib/ApiError.js';

export interface ProcessAllocationParams {
  orgId: string;
  paymentId: string;
  leaseId: string;
  amountPoisha: number;
  method: string;
  outboxType?: 'payment.confirmed';
}

export interface ProcessAllocationResult {
  allocationRecords: Array<{
    id: string;
    orgId: string;
    paymentId: string;
    billId: string;
    amountPoisha: bigint;
  }>;
  receipt: {
    id: string;
    orgId: string;
    paymentId: string;
    number: string;
    status: string;
  };
  receiptNumber: string;
}

/**
 * Shared implementation of Rule 5: Payment Allocation & Receipt Generation.
 * Atomically locks unpaid/partially paid bills in ascending period order,
 * applies payment allocation, creates credit entry for any overpayment,
 * reserves a gapless receipt sequence number based on the Dhaka calendar year,
 * creates the receipt record, and enqueues outbox message.
 */
export async function processPaymentAllocationAndReceipt(
  tx: Tx,
  params: ProcessAllocationParams,
): Promise<ProcessAllocationResult> {
  const lockedBills = await tx.$queryRaw<
    Array<{
      id: string;
      period_month: string;
      total_poisha: bigint;
      paid_poisha: bigint;
      status: string;
    }>
  >`SELECT id, period_month::text, total_poisha, paid_poisha, status::text
    FROM bills
    WHERE org_id = ${params.orgId}::uuid AND lease_id = ${params.leaseId}::uuid AND status IN ('issued', 'partially_paid')
    ORDER BY period_month ASC FOR UPDATE`;

  const now = new Date(clock.now());

  const billsToAllocate = lockedBills.map(
    (b: { id: string; period_month: string; total_poisha: bigint; paid_poisha: bigint }) => ({
      id: b.id,
      periodMonth: b.period_month,
      totalPoisha: Number(b.total_poisha),
      paidPoisha: Number(b.paid_poisha),
    }),
  );

  const { allocations, creditPoisha } = allocatePayment({
    amountPoisha: params.amountPoisha,
    bills: billsToAllocate,
  });

  const allocationRecords = [];
  for (const alloc of allocations) {
    const pa = await tx.paymentAllocation.create({
      data: {
        orgId: params.orgId,
        paymentId: params.paymentId,
        billId: alloc.billId,
        amountPoisha: BigInt(alloc.amountPoisha),
      },
    });
    allocationRecords.push(pa);

    await tx.bill.update({
      where: { id: alloc.billId },
      data: {
        paidPoisha: { increment: BigInt(alloc.amountPoisha) },
        status: alloc.status,
        updatedAt: now,
      },
    });
  }

  if (creditPoisha > 0) {
    await tx.creditEntry.create({
      data: {
        orgId: params.orgId,
        leaseId: params.leaseId,
        amountPoisha: BigInt(creditPoisha),
        kind: 'overpayment',
        paymentId: params.paymentId,
      },
    });
  }

  const dhakaDateStr = getDhakaDateString(now);
  const year = Number(dhakaDateStr.slice(0, 4));
  const counterRes = await tx.$queryRaw<Array<{ last_seq: number }>>`
    INSERT INTO receipt_counters (org_id, year, last_seq, created_at, updated_at)
    VALUES (${params.orgId}::uuid, ${year}, 1, now(), now())
    ON CONFLICT (org_id, year)
    DO UPDATE SET last_seq = receipt_counters.last_seq + 1, updated_at = now()
    RETURNING last_seq`;

  const lastSeq = counterRes[0]!.last_seq;
  const receiptNumber = `BM-${year}-${String(lastSeq).padStart(6, '0')}`;

  const receipt = await tx.receipt.create({
    data: {
      orgId: params.orgId,
      paymentId: params.paymentId,
      number: receiptNumber,
      status: 'valid',
    },
  });

  const outboxType = params.outboxType ?? 'payment.confirmed';
  await tx.outboxMessage.createMany({
    data: [
      {
        orgId: params.orgId,
        type: outboxType,
        payload: {
          paymentId: params.paymentId,
          leaseId: params.leaseId,
          amountPoisha: params.amountPoisha,
          method: params.method,
          receiptNumber,
        },
      },
    ],
  });

  await closeClearedEndedLease(tx, params.orgId, params.leaseId);

  return { allocationRecords, receipt, receiptNumber };
}

export interface CreditEntryRow {
  orgId: string;
  leaseId: string;
  kind: 'overpayment' | 'applied' | 'reversed';
  amountPoisha: number;
  billId?: string | null;
  note?: string | null;
}

/**
 * One `credit_entries` row. `created_at` is `clock_timestamp()` (not the transaction's `now()`), so rows written
 * in one transaction keep their insertion order in the ledger (a deposit turned into credit, then applied).
 */
export async function insertCreditEntry(tx: Tx, row: CreditEntryRow): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO credit_entries (org_id, lease_id, amount_poisha, kind, bill_id, note, created_at, updated_at)
    VALUES (${row.orgId}::uuid, ${row.leaseId}::uuid, ${BigInt(row.amountPoisha)},
            ${row.kind}::credit_entry_kind, ${row.billId ?? null}::uuid, ${row.note ?? null},
            clock_timestamp(), clock_timestamp())
  `;
}

/**
 * Rule 5 for credit: applies the lease's whole available credit (Σ credit_entries) to its unpaid bills, oldest
 * period first, with the same allocation function payments use. Each bill gets an `applied` row (negative, with
 * `bill_id`) and its `paid_poisha` + status recomputed. The caller holds the lease lock. Returns the credit left.
 */
export async function applyLeaseCreditToBills(tx: Tx, orgId: string, leaseId: string): Promise<number> {
  const creditRow = await tx.$queryRaw<Array<{ sum: string }>>`
    SELECT coalesce(sum(amount_poisha), 0)::text AS sum
    FROM credit_entries
    WHERE org_id = ${orgId}::uuid AND lease_id = ${leaseId}::uuid
  `;
  const available = Number(creditRow[0]?.sum ?? '0');
  if (available <= 0) return 0;

  const lockedBills = await tx.$queryRaw<
    Array<{ id: string; period_month: string; total_poisha: bigint; paid_poisha: bigint }>
  >`SELECT id, period_month::text, total_poisha, paid_poisha
    FROM bills
    WHERE org_id = ${orgId}::uuid AND lease_id = ${leaseId}::uuid AND status IN ('issued', 'partially_paid')
    ORDER BY period_month ASC FOR UPDATE`;

  const { allocations, creditPoisha } = allocatePayment({
    amountPoisha: available,
    bills: lockedBills.map((b) => ({
      id: b.id,
      periodMonth: b.period_month,
      totalPoisha: Number(b.total_poisha),
      paidPoisha: Number(b.paid_poisha),
    })),
  });

  for (const alloc of allocations) {
    await insertCreditEntry(tx, {
      orgId,
      leaseId,
      kind: 'applied',
      amountPoisha: -alloc.amountPoisha,
      billId: alloc.billId,
    });
    await tx.bill.update({
      where: { id: alloc.billId },
      data: { paidPoisha: { increment: BigInt(alloc.amountPoisha) }, status: alloc.status },
    });
  }
  return creditPoisha;
}

/** An `ended_with_dues` lease whose bills are all settled becomes `ended` (07-BILLING Rule 7). */
export async function closeClearedEndedLease(tx: Tx, orgId: string, leaseId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ status: string; open: string }>>`
    SELECT l.status::text AS status,
           (SELECT coalesce(sum(b.total_poisha - b.paid_poisha), 0)
              FROM bills b
             WHERE b.org_id = l.org_id AND b.lease_id = l.id
               AND b.status IN ('issued', 'partially_paid'))::text AS open
    FROM leases l
    WHERE l.org_id = ${orgId}::uuid AND l.id = ${leaseId}::uuid
  `;
  const row = rows[0];
  if (row && row.status === 'ended_with_dues' && Number(row.open) <= 0) {
    await tx.lease.update({ where: { id: leaseId }, data: { status: 'ended' } });
  }
}

/**
 * Why a lease cannot take this money any more (#53), or null when it can. The caller holds the lease lock.
 *  - `ended`: the settlement is final; money that arrives later would become credit nobody sees.
 *  - `ended_with_dues`: only up to the open balance of its bills (the lease flips to `ended` when it is cleared).
 */
export async function paymentBlockedReason(
  tx: Tx,
  orgId: string,
  leaseId: string,
  amountPoisha: number,
): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ status: string; open: string }>>`
    SELECT l.status::text AS status,
           (SELECT coalesce(sum(b.total_poisha - b.paid_poisha), 0)
              FROM bills b
             WHERE b.org_id = l.org_id AND b.lease_id = l.id
               AND b.status IN ('issued', 'partially_paid'))::text AS open
    FROM leases l
    WHERE l.org_id = ${orgId}::uuid AND l.id = ${leaseId}::uuid
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.status === 'ended') {
    return 'This lease has ended and its settlement is final; money received after move-out is handled outside the app';
  }
  if (row.status === 'ended_with_dues' && amountPoisha > Number(row.open)) {
    return `This lease has ended; a payment can be at most its open dues of ${formatMoney(Number(row.open))}`;
  }
  return null;
}

/** Throws 409 CONFLICT when {@link paymentBlockedReason} refuses the payment. */
export async function assertLeaseAcceptsPayment(
  tx: Tx,
  orgId: string,
  leaseId: string,
  amountPoisha: number,
): Promise<void> {
  const reason = await paymentBlockedReason(tx, orgId, leaseId, amountPoisha);
  if (reason) throw ApiError.conflict(reason);
}
