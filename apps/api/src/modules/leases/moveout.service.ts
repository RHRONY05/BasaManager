import crypto from 'node:crypto';
import type { Logger } from 'pino';
import {
  DomainError,
  computeMoveOutSettlement,
  computeSettlement,
  electricityCharge,
  prorate,
  prorationFactor,
} from '@bm/domain';
import type {
  EndLeaseInput,
  GiveNoticeInput,
  LeaseSettlement,
  SettlementLineKind,
} from '@bm/shared/api/leases';
import { Prisma as PrismaNs, type Db, type TenantCtx, type Tx } from '../../config/db';
import type { Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { ApiError } from '../../lib/ApiError';
import { clock, getDhakaDateString } from '../../lib/clock';
import { createLogger } from '../../lib/logger';
import { leaveBuildingRooms, leaveOrgRoom } from '../../realtime/emit';
import { computeDueDate, resolvePreviousReading } from '../billing/billing.service';
import { applyLeaseCreditToBills, insertCreditEntry } from '../payments/allocation';

export type MoveOutEnv = Pick<Env, 'APP_ENV' | 'STORAGE_DRIVER'>;

const LIVE_STATUSES = ['pending', 'active', 'notice'] as const;

/** Bill line kinds the move-out recomputes; anything else on a draft (adjustments) is kept and counted. */
const RECOMPUTED_KINDS = new Set(['rent', 'fixed_charge', 'electricity']);

/** Bill statuses of an issued move-out month: the bill is adjusted with proration lines, never re-created. */
const ISSUED_STATUSES = new Set(['issued', 'partially_paid', 'paid']);

/** Label prefix of the adjustment lines added to an issued move-out month (07-BILLING Rule 7). */
export const MOVE_OUT_PRORATION_LABEL = 'Move-out proration';
/** Label of the line that brings a final bill pushed below zero by a discount back to zero. */
export const BELOW_ZERO_LABEL = 'Move-out: amount below zero moved to lease credit';

export const CREDIT_NOTE_DEPOSIT_APPLIED = 'deposit applied at move-out';
export const CREDIT_NOTE_PRORATION = 'move-out proration';
export const CREDIT_NOTE_REFUNDED = 'credit refunded at move-out';

interface DraftLine {
  id: string;
  kind: string;
  label: string;
  amountPoisha: number;
}

type Meta = Record<string, unknown>;
type BillLineOut = { kind: 'rent' | 'fixed_charge' | 'electricity'; label: string; amountPoisha: number };
type AddedLine = { kind: 'adjustment' | 'electricity'; label: string; amountPoisha: number; meta: Meta };
type BillStatusOut = 'issued' | 'partially_paid' | 'paid';

interface FinalBillCommon {
  added: AddedLine[];
  totalPoisha: number;
  paidPoisha: number;
  /** Paid above the new total, or a discount below zero: becomes lease credit (`overpayment`, with the bill id). */
  excessPoisha: number;
  status: BillStatusOut;
}

interface Recomputed {
  /** Rent, fixed charges and electricity recomputed for the days lived. */
  lines: BillLineOut[];
  factor: number;
  electricityMeta: Meta | null;
}

export interface MoveOutPlan {
  settlement: LeaseSettlement;
  lease: {
    id: string;
    orgId: string;
    startDate: string;
    unitId: string;
    buildingId: string;
    unitLabel: string;
    dueDay: number;
    electricityRatePoisha: number;
  };
  /**
   * What to do with the bill of the move-out month: create it, rewrite its draft, or adjust the issued one.
   * `added` lines are inserted as they are (issued-month proration, move-out electricity, below-zero balance).
   */
  finalBill:
    | ({ mode: 'create' } & FinalBillCommon & Recomputed)
    | ({ mode: 'rewrite'; billId: string; existing: DraftLine[] } & FinalBillCommon & Recomputed)
    | ({ mode: 'adjust'; billId: string } & FinalBillCommon)
    | { mode: 'none' };
  periodMonth: string;
  depositHeld: number;
  moveOutReading: number | null;
}

/** Thrown inside the end transaction when a bill for the move-out month appeared after it was planned. */
class FinalBillRace extends Error {}

function dateStr(d: Date | string): string {
  return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
}

function utcDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function nextMonth(periodMonth: string): Date {
  const [y, m] = periodMonth.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1));
}

function lineMeta(kind: string, f: { factor: number; electricityMeta: Meta | null }): Meta {
  if (kind === 'electricity') return f.electricityMeta ?? {};
  return f.factor < 1 ? { factor: f.factor } : {};
}

function badInput(path: string, message: string): ApiError {
  return ApiError.validation([{ path, message }]);
}

function billStatus(totalPoisha: number, paidPoisha: number): BillStatusOut {
  if (paidPoisha >= totalPoisha) return 'paid';
  return paidPoisha > 0 ? 'partially_paid' : 'issued';
}

/** Rule 7 deposit split: what the dues take (never negative, never above what is held) and what goes back. */
export function depositSplit(depositHeld: number, totalDues: number) {
  const held = Math.max(depositHeld, 0);
  const applied = Math.max(0, Math.min(held, totalDues));
  return { applied, refunded: held - applied };
}

/**
 * Move-out (V15): give notice, preview the Rule 7 settlement, end the lease with the prorated final bill,
 * deposit entries, the bills settled from deposit + credit, tenant removal, outbox rows and a settlement PDF
 * job, all in one transaction.
 */
export class MoveOutService {
  constructor(
    private readonly prisma: Db,
    private readonly env: MoveOutEnv = { APP_ENV: 'dev', STORAGE_DRIVER: 'local' },
    private readonly logger: Logger = createLogger({ level: 'info' }),
  ) {}

  async giveNotice(ctx: TenantCtx, leaseId: string, input: GiveNoticeInput) {
    const orgId = ctx.orgId!;
    return this.prisma.$tx(ctx, async (tx) => {
      const lease = await this.lockLease(tx, orgId, leaseId);

      if (ctx.role === 'tenant') {
        const onLease = await tx.leaseTenant.findFirst({
          where: { orgId, leaseId, membership: { userId: ctx.userId } },
          select: { leaseId: true },
        });
        if (!onLease) throw ApiError.notFound('Lease not found');
      } else if (ctx.role !== 'landlord') {
        throw ApiError.forbidden('You cannot give notice for this lease');
      }

      const today = getDhakaDateString(clock.now());
      if (input.moveOutDate < today) {
        throw badInput('moveOutDate', 'Move-out date cannot be in the past');
      }
      if (input.moveOutDate < lease.startDate) {
        throw badInput('moveOutDate', 'Move-out date cannot be before the lease start date');
      }
      if (lease.status !== 'active') {
        throw ApiError.conflict('Notice can only be given on an active lease');
      }

      await tx.lease.update({
        where: { id: leaseId },
        data: { status: 'notice', noticeDate: utcDate(today), endDate: utcDate(input.moveOutDate) },
      });

      return { id: leaseId, status: 'notice' as const, noticeDate: today, moveOutDate: input.moveOutDate };
    });
  }

  async previewSettlement(ctx: TenantCtx, leaseId: string, moveOutDate: string, moveOutReading?: number) {
    const orgId = ctx.orgId!;
    return this.prisma.$tx(ctx, async (tx) => {
      const lease = await tx.lease.findFirst({ where: { id: leaseId, orgId }, select: { id: true } });
      if (!lease) throw ApiError.notFound('Lease not found');
      this.requireLandlord(ctx);
      const plan = await this.buildPlan(tx, orgId, leaseId, moveOutDate, moveOutReading);
      return plan.settlement;
    });
  }

  async endLease(ctx: TenantCtx, leaseId: string, input: EndLeaseInput) {
    let result: Awaited<ReturnType<MoveOutService['endInTx']>>;
    try {
      result = await this.prisma.$tx(ctx, (tx) => this.endInTx(ctx, tx, leaseId, input));
    } catch (err) {
      if (!(err instanceof FinalBillRace)) throw err;
      // A bill for the month was created between the plan and the insert: plan again (now a rewrite), once.
      result = await this.prisma.$tx(ctx, (tx) => this.endInTx(ctx, tx, leaseId, input));
    }

    // Realtime goes out only after the commit (#40): a former tenant stops getting building and request events.
    // The lease is already ended, so a socket failure is logged and never turns the response into an error.
    try {
      for (const userId of result.leaveBuildingUserIds) {
        await leaveBuildingRooms(userId, [result.buildingId], result.requestIds);
      }
      for (const userId of result.removedUserIds) {
        await leaveOrgRoom(userId, result.orgId);
      }
    } catch (err: unknown) {
      this.logger.warn({ err, leaseId }, 'Move-out: leaving realtime rooms failed after commit');
    }

    return result.body;
  }

  // ── helpers ───────────────────────────────────────────────────────────────────────────────────────

  private async endInTx(ctx: TenantCtx, tx: Tx, leaseId: string, input: EndLeaseInput) {
    const orgId = ctx.orgId!;
    await this.lockLease(tx, orgId, leaseId);
    this.requireLandlord(ctx);

    const plan = await this.buildPlan(tx, orgId, leaseId, input.moveOutDate, input.moveOutReading);
    const { settlement } = plan;
    const now = clock.now();

    // 1. The final bill of the move-out month: created, rewritten from its draft, or adjusted when issued.
    const finalBillId = await this.writeFinalBill(ctx, tx, orgId, leaseId, plan, now);
    if (finalBillId && settlement.finalBill) settlement.finalBill.billId = finalBillId;

    // 2. Deposit ledger: apply what the dues need, refund the rest. History only, nothing is edited.
    const applied = settlement.depositAppliedPoisha;
    const refunded = settlement.depositRefundedPoisha;
    const depositRows: Prisma.DepositEntryCreateManyInput[] = [];
    if (applied > 0) {
      depositRows.push({
        orgId,
        leaseId,
        kind: 'applied_to_dues',
        amountPoisha: BigInt(applied),
        note: 'Applied to dues at move-out',
        recordedBy: ctx.userId,
      });
    }
    if (refunded > 0) {
      depositRows.push({
        orgId,
        leaseId,
        kind: 'refunded',
        amountPoisha: BigInt(refunded),
        note: 'Refunded at move-out',
        recordedBy: ctx.userId,
      });
    }
    if (depositRows.length > 0) await tx.depositEntry.createMany({ data: depositRows });

    // 3. Settle the bills: the applied deposit becomes lease credit, then all credit pays the bills oldest
    //    first (Rule 5). What is left was refunded with the settlement, so it leaves the credit ledger.
    if (applied > 0) {
      await insertCreditEntry(tx, {
        orgId,
        leaseId,
        kind: 'overpayment',
        amountPoisha: applied,
        note: CREDIT_NOTE_DEPOSIT_APPLIED,
      });
    }
    const leftover = await applyLeaseCreditToBills(tx, orgId, leaseId);
    if (leftover > 0) {
      await insertCreditEntry(tx, {
        orgId,
        leaseId,
        kind: 'reversed',
        amountPoisha: -leftover,
        note: CREDIT_NOTE_REFUNDED,
      });
    }

    // 4. The settlement PDF placeholder (the worker renders it) and the outbox rows.
    const fileId = crypto.randomUUID();
    await tx.file.create({
      data: {
        id: fileId,
        orgId,
        provider: this.env.STORAGE_DRIVER === 'cloudinary' ? 'cloudinary' : 'local',
        publicId: `basamanager/${this.env.APP_ENV}/org/${orgId}/settlement_pdf/${fileId}`,
        resourceType: 'raw',
        format: 'pdf',
        mime: 'application/pdf',
        sizeBytes: 0,
        sha256: '',
        kind: 'settlement_pdf',
        uploadedBy: ctx.userId,
      },
    });

    // 5. The lease itself.
    await tx.lease.update({
      where: { id: leaseId },
      data: {
        status: settlement.leaseStatus,
        endDate: utcDate(input.moveOutDate),
        moveOutReading: plan.moveOutReading,
        settlementJson: { ...settlement, fileId } as unknown as Prisma.InputJsonValue,
      },
    });

    // 6. Former tenants lose their membership unless they live on in another lease of this organisation.
    const tenants = await tx.leaseTenant.findMany({
      where: { orgId, leaseId },
      select: { membershipId: true, membership: { select: { userId: true } } },
    });
    const removedUserIds: string[] = [];
    const leaveBuildingUserIds: string[] = [];
    for (const t of tenants) {
      const userId = t.membership.userId;
      const otherLive = await tx.leaseTenant.findMany({
        where: {
          orgId,
          membershipId: t.membershipId,
          leaseId: { not: leaseId },
          lease: { status: { in: [...LIVE_STATUSES] } },
        },
        select: { lease: { select: { unit: { select: { buildingId: true } } } } },
      });
      if (otherLive.length === 0) {
        await tx.membership.updateMany({
          where: { id: t.membershipId, orgId, role: 'tenant' },
          data: { status: 'removed' },
        });
        removedUserIds.push(userId);
      }
      // Someone with another live lease in the same building keeps that building's rooms.
      if (!otherLive.some((l) => l.lease.unit.buildingId === plan.lease.buildingId)) {
        leaveBuildingUserIds.push(userId);
      }
    }
    const requests = await tx.maintenanceRequest.findMany({
      where: { orgId, leaseId },
      select: { id: true },
    });

    await tx.outboxMessage.createMany({
      data: [
        {
          orgId,
          type: 'lease.ended',
          payload: {
            leaseId,
            orgId,
            unitLabel: plan.lease.unitLabel,
            outcome: settlement.outcome,
            settlementPoisha: settlement.settlementPoisha,
            // Former tenants have lost their membership: the account page is what they can still open.
            link: '/account',
          },
        },
        {
          orgId,
          type: 'pdf.render',
          payload: { kind: 'settlement', leaseId, fileId },
          nextAttemptAt: now,
        },
      ],
    });

    return {
      body: {
        leaseId,
        status: settlement.leaseStatus,
        endDate: input.moveOutDate,
        settlement,
        settlementFileId: fileId,
      },
      orgId,
      buildingId: plan.lease.buildingId,
      removedUserIds,
      leaveBuildingUserIds,
      requestIds: requests.map((r) => r.id),
    };
  }

  /** Writes the move-out month's bill per the plan; returns its id (null when there is none). */
  private async writeFinalBill(
    ctx: TenantCtx,
    tx: Tx,
    orgId: string,
    leaseId: string,
    plan: MoveOutPlan,
    now: Date,
  ): Promise<string | null> {
    const f = plan.finalBill;
    if (f.mode === 'none') return null;

    let billId: string;
    if (f.mode === 'create') {
      try {
        const bill = await tx.bill.create({
          data: {
            orgId,
            leaseId,
            periodMonth: utcDate(plan.periodMonth),
            dueDate: computeDueDate(plan.periodMonth, plan.lease.dueDay),
            status: f.status,
            needsReading: false,
            totalPoisha: BigInt(f.totalPoisha),
            paidPoisha: 0n,
            issuedAt: now,
            issuedBy: ctx.userId,
          },
          select: { id: true },
        });
        billId = bill.id;
      } catch (err) {
        if (err instanceof PrismaNs.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new FinalBillRace('A bill for the move-out month was created concurrently');
        }
        throw err;
      }
      await tx.billLine.createMany({
        data: f.lines.map((l) => ({
          orgId,
          billId,
          kind: l.kind,
          label: l.label,
          amountPoisha: BigInt(l.amountPoisha),
          meta: lineMeta(l.kind, f) as Prisma.InputJsonValue,
        })),
      });
    } else if (f.mode === 'rewrite') {
      billId = f.billId;
      await this.rewriteDraft(tx, orgId, f);
      await tx.bill.update({
        where: { id: billId },
        data: {
          status: f.status,
          needsReading: false,
          totalPoisha: BigInt(f.totalPoisha),
          issuedAt: now,
          issuedBy: ctx.userId,
        },
      });
    } else {
      billId = f.billId;
      await tx.bill.update({
        where: { id: billId },
        data: { totalPoisha: BigInt(f.totalPoisha), paidPoisha: BigInt(f.paidPoisha), status: f.status },
      });
    }

    if (f.added.length > 0) {
      await tx.billLine.createMany({
        data: f.added.map((l) => ({
          orgId,
          billId,
          kind: l.kind,
          label: l.label,
          amountPoisha: BigInt(l.amountPoisha),
          meta: l.meta as Prisma.InputJsonValue,
          createdBy: ctx.userId,
        })),
      });
    }
    if (f.excessPoisha > 0) {
      await insertCreditEntry(tx, {
        orgId,
        leaseId,
        kind: 'overpayment',
        amountPoisha: f.excessPoisha,
        billId,
        note: CREDIT_NOTE_PRORATION,
      });
    }
    return billId;
  }

  private requireLandlord(ctx: TenantCtx): void {
    if (ctx.role !== 'landlord') {
      throw ApiError.forbidden('Only landlords can settle and end leases');
    }
  }

  /** `SELECT … FOR UPDATE` on the lease (lock order: lease, then bills). 404 when it is not in this org. */
  private async lockLease(tx: Tx, orgId: string, leaseId: string) {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string; start_date: Date }>>`
      SELECT id, status::text AS status, start_date
      FROM leases
      WHERE id = ${leaseId}::uuid AND org_id = ${orgId}::uuid
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) throw ApiError.notFound('Lease not found');
    return { id: row.id, status: row.status, startDate: dateStr(row.start_date) };
  }

  /** Reads everything and computes the settlement. Writes nothing. */
  async buildPlan(
    tx: Tx,
    orgId: string,
    leaseId: string,
    moveOutDate: string,
    moveOutReading: number | undefined,
  ): Promise<MoveOutPlan> {
    const lease = await tx.lease.findFirst({
      where: { id: leaseId, orgId },
      include: { unit: { include: { building: true } }, charges: true },
    });
    if (!lease) throw ApiError.notFound('Lease not found');
    if (lease.status !== 'active' && lease.status !== 'notice') {
      throw ApiError.conflict('Only an active lease, or one on notice, can be settled');
    }
    // #53: money in flight would land after the settlement (as credit nobody sees). Settle it first:
    // staff confirm or reject the claims; an SSLCommerz intent resolves by IPN, the recheck job or 24 h expiry.
    const [pendingClaims, inFlightIntents] = await Promise.all([
      tx.payment.count({ where: { orgId, leaseId, status: 'pending_claim' } }),
      tx.paymentIntent.count({ where: { orgId, leaseId, status: 'initiated' } }),
    ]);
    if (pendingClaims > 0 || inFlightIntents > 0) {
      throw ApiError.conflict('Resolve pending payment claims and online payments first');
    }
    const startDate = dateStr(lease.startDate);
    if (moveOutDate < startDate) {
      throw badInput('moveOutDate', 'Move-out date cannot be before the lease start date');
    }
    const currentMonth = getDhakaDateString(clock.now()).slice(0, 7);
    if (moveOutDate.slice(0, 7) > currentMonth) {
      throw badInput('moveOutDate', 'Move-out date cannot be in a later month than the current one');
    }

    const periodMonth = `${moveOutDate.slice(0, 7)}-01`;
    const periodDate = utcDate(periodMonth);

    const [depositEntries, creditAgg, bills] = await Promise.all([
      tx.depositEntry.findMany({ where: { orgId, leaseId }, select: { kind: true, amountPoisha: true } }),
      tx.creditEntry.aggregate({ where: { orgId, leaseId }, _sum: { amountPoisha: true } }),
      tx.bill.findMany({
        where: { orgId, leaseId },
        include: { lines: true },
        orderBy: { periodMonth: 'asc' },
      }),
    ]);

    const latestBillMonth = bills.length > 0 ? dateStr(bills[bills.length - 1]!.periodMonth) : null;
    if (latestBillMonth && periodMonth < latestBillMonth) {
      throw badInput(
        'moveOutDate',
        'Move-out date cannot be before the month of the latest bill of this lease',
      );
    }
    // A draft of an earlier month is neither a due nor the final bill: the landlord settles it first.
    if (bills.some((b) => b.status === 'draft' && dateStr(b.periodMonth) < periodMonth)) {
      throw ApiError.conflict('Issue or void the draft bills of earlier months first');
    }

    let depositHeld = 0;
    for (const d of depositEntries) {
      if (d.kind === 'received') depositHeld += Number(d.amountPoisha);
      else depositHeld -= Number(d.amountPoisha);
    }
    const heldForSettlement = Math.max(depositHeld, 0);
    const credit = Math.max(Number(creditAgg._sum.amountPoisha ?? 0n), 0);

    const monthBill = bills.find((b) => dateStr(b.periodMonth) === periodMonth);
    const mode: MoveOutPlan['finalBill']['mode'] = !monthBill
      ? 'create'
      : monthBill.status === 'draft'
        ? 'rewrite'
        : ISSUED_STATUSES.has(monthBill.status)
          ? 'adjust'
          : 'none';

    // The move-out month's own bill is the final bill; every other open bill is an "earlier" due.
    const unpaidBills = bills
      .filter(
        (b) =>
          b.id !== monthBill?.id &&
          (b.status === 'issued' || b.status === 'partially_paid') &&
          b.totalPoisha > b.paidPoisha,
      )
      .map((b) => ({
        billId: b.id,
        periodMonth: dateStr(b.periodMonth),
        balancePoisha: Number(b.totalPoisha - b.paidPoisha),
      }));
    const unpaidList = unpaidBills.map((b) => b.balancePoisha);

    // Electricity of the final month (submeter units): the move-out reading against the previous reading.
    // A draft or new bill bills everything since the last reading before the month; an issued bill already
    // carries the usage up to its own month's reading, so the move-out line starts from that one.
    let electricityPoisha = 0;
    let electricityMeta: Meta | null = null;
    if (lease.unit.electricityMode === 'submeter') {
      if (moveOutReading === undefined) {
        throw badInput('moveOutReading', 'The meter reading at move-out is required for this unit');
      }
      const prev = await resolvePreviousReading(
        tx,
        orgId,
        lease.unitId,
        mode === 'adjust' ? nextMonth(periodMonth) : periodDate,
        lease.moveInReading,
        lease.startDate,
      );
      try {
        const elec = electricityCharge({
          prev,
          curr: moveOutReading,
          ratePoisha: lease.unit.building.electricityRatePoisha,
        });
        electricityPoisha = elec.amountPoisha;
        electricityMeta = {
          prev,
          curr: moveOutReading,
          units: elec.units,
          ratePoisha: lease.unit.building.electricityRatePoisha,
          meterReplaced: false,
        };
      } catch (err) {
        if (err instanceof DomainError) {
          throw badInput('moveOutReading', 'The move-out reading is lower than the previous reading');
        }
        throw err;
      }
    }

    const moveInDate = startDate.slice(0, 7) === periodMonth.slice(0, 7) ? startDate : undefined;
    const proration = { periodMonth, moveInDate, moveOutDate };
    const factor = prorationFactor(proration);

    let finalBill: MoveOutPlan['finalBill'] = { mode: 'none' };
    const warnings: string[] = [];
    let finalBillOut: LeaseSettlement['finalBill'] = null;
    let finalBalance = 0;
    let excess = 0;

    if (mode !== 'none') {
      // Lines the move-out adds to the bill (issued month: proration adjustments + move-out electricity).
      const added: AddedLine[] = [];
      let recomputed: BillLineOut[] = [];
      let shownLines: NonNullable<LeaseSettlement['finalBill']>['lines'];
      let rawTotal: number;
      let oldPaid = 0;
      let existing: DraftLine[] = [];

      if (mode === 'adjust') {
        const bill = monthBill!;
        const billed = (kind: string, label?: string) =>
          bill.lines
            .filter((l) => l.kind === kind && (label === undefined || l.label === label))
            .reduce((s, l) => s + Number(l.amountPoisha), 0);
        // Prorated minus what the bill charged, per line; only ever a reduction.
        const reduce = (name: string, billedPoisha: number, fullPoisha: number) => {
          const diff = prorate(fullPoisha, proration) - billedPoisha;
          if (billedPoisha > 0 && diff < 0) {
            added.push({
              kind: 'adjustment',
              label: `${MOVE_OUT_PRORATION_LABEL}: ${name}`,
              amountPoisha: diff,
              meta: { factor, moveOutDate },
            });
          }
        };
        reduce('Rent', billed('rent'), Number(lease.monthlyRentPoisha));
        // Each lease charge is matched to the bill's fixed_charge line by label; a renamed charge falls back to
        // an unmatched line of the same amount. No match: skipped with a warning (never a silent overcharge).
        const fixedLines = bill.lines.filter((l) => l.kind === 'fixed_charge');
        const used = new Set<string>();
        const unmatched: Array<{ name: string; amountPoisha: number }> = [];
        for (const c of lease.charges) {
          const byLabel = fixedLines.filter((l) => l.label === c.name);
          if (byLabel.length > 0) {
            for (const l of byLabel) used.add(l.id);
            reduce(
              c.name,
              byLabel.reduce((sum, l) => sum + Number(l.amountPoisha), 0),
              Number(c.amountPoisha),
            );
          } else {
            unmatched.push({ name: c.name, amountPoisha: Number(c.amountPoisha) });
          }
        }
        for (const c of unmatched) {
          const line = fixedLines.find((l) => !used.has(l.id) && Number(l.amountPoisha) === c.amountPoisha);
          if (line) {
            used.add(line.id);
            reduce(line.label, Number(line.amountPoisha), c.amountPoisha);
          } else {
            warnings.push(
              `The charge "${c.name}" is not on the issued bill of the move-out month, so it was not prorated. Check the bill and add an adjustment if needed.`,
            );
          }
        }
        if (electricityPoisha > 0) {
          added.push({
            kind: 'electricity',
            label: 'Electricity (move-out reading)',
            amountPoisha: electricityPoisha,
            meta: electricityMeta ?? {},
          });
        }
        shownLines = bill.lines.map((l) => ({
          // bill_line_kind values are a subset of the settlement line kinds (shared schema).
          kind: l.kind as SettlementLineKind,
          label: l.label,
          amountPoisha: Number(l.amountPoisha),
        }));
        rawTotal = Number(bill.totalPoisha) + added.reduce((s, l) => s + l.amountPoisha, 0);
        oldPaid = Number(bill.paidPoisha);
      } else {
        // A draft keeps any lines that are not recomputed (adjustments); they count as dues or credit.
        const draftLines: DraftLine[] =
          mode === 'rewrite'
            ? monthBill!.lines.map((l) => ({
                id: l.id,
                kind: l.kind,
                label: l.label,
                amountPoisha: Number(l.amountPoisha),
              }))
            : [];
        const extras = draftLines.filter((l) => !RECOMPUTED_KINDS.has(l.kind));
        existing = draftLines.filter((l) => RECOMPUTED_KINDS.has(l.kind));
        const r = computeMoveOutSettlement({
          periodMonth,
          moveOutDate,
          moveInDate,
          monthlyRentPoisha: Number(lease.monthlyRentPoisha),
          fixedCharges: lease.charges.map((c) => ({ name: c.name, amountPoisha: Number(c.amountPoisha) })),
          electricityPoisha,
          depositPoisha: heldForSettlement,
          unpaidBalancesPoisha: unpaidList,
          creditPoisha: credit,
        });
        recomputed = r.finalBill.lines;
        shownLines = [
          ...r.finalBill.lines,
          ...extras.map((l) => ({
            kind: (l.amountPoisha < 0 ? 'discount' : 'adjustment') as SettlementLineKind,
            label: l.label,
            amountPoisha: l.amountPoisha,
          })),
        ];
        rawTotal = r.finalBill.totalPoisha + extras.reduce((sum, l) => sum + l.amountPoisha, 0);
      }

      // A bill total is never negative (bills_total_check): what a discount takes below zero is balanced by a
      // line and becomes lease credit, refunded with the settlement.
      const belowZero = Math.max(-rawTotal, 0);
      if (belowZero > 0) {
        added.push({
          kind: 'adjustment',
          label: BELOW_ZERO_LABEL,
          amountPoisha: belowZero,
          meta: { moveOutDate },
        });
      }
      const totalPoisha = rawTotal + belowZero;
      const paidPoisha = Math.min(oldPaid, totalPoisha);
      excess = oldPaid - paidPoisha + belowZero;
      finalBalance = totalPoisha - paidPoisha;
      finalBillOut = {
        billId: mode === 'create' ? null : monthBill!.id,
        lines: [
          ...shownLines,
          ...added.map((l) => ({ kind: l.kind, label: l.label, amountPoisha: l.amountPoisha })),
        ],
        totalPoisha,
      };
      const common = {
        added,
        totalPoisha,
        paidPoisha,
        excessPoisha: excess,
        status: billStatus(totalPoisha, paidPoisha),
      };
      const persist = { lines: recomputed, factor, electricityMeta };
      finalBill =
        mode === 'create'
          ? { mode, ...common, ...persist }
          : mode === 'rewrite'
            ? { mode, billId: monthBill!.id, existing, ...common, ...persist }
            : { mode, billId: monthBill!.id, ...common };
    }

    const totalDuesPoisha = unpaidList.reduce((s, b) => s + b, 0) + finalBalance;
    const creditOut = credit + excess;
    const base = computeSettlement({
      depositPoisha: heldForSettlement,
      unpaidBalancesPoisha: [totalDuesPoisha],
      creditPoisha: creditOut,
    });
    const split = depositSplit(depositHeld, totalDuesPoisha);
    const settlement: LeaseSettlement = {
      moveOutDate,
      finalBill: finalBillOut,
      unpaidBills,
      totalDuesPoisha,
      depositHeldPoisha: depositHeld,
      creditPoisha: creditOut,
      depositAppliedPoisha: split.applied,
      depositRefundedPoisha: split.refunded,
      // The part of the refund that is lease credit rather than deposit.
      creditRefundedPoisha: Math.max(Math.max(base.settlementPoisha, 0) - split.refunded, 0),
      settlementPoisha: base.settlementPoisha,
      refundPoisha: Math.max(base.settlementPoisha, 0),
      amountOwedPoisha: Math.max(-base.settlementPoisha, 0),
      outcome: base.outcome,
      leaseStatus: base.leaseStatus,
      warnings,
    };

    return {
      settlement,
      lease: {
        id: lease.id,
        orgId,
        startDate,
        unitId: lease.unitId,
        buildingId: lease.unit.buildingId,
        unitLabel: lease.unit.label,
        dueDay: lease.unit.building.dueDay,
        electricityRatePoisha: lease.unit.building.electricityRatePoisha,
      },
      finalBill,
      periodMonth,
      depositHeld: heldForSettlement,
      moveOutReading: moveOutReading ?? null,
    };
  }

  /** bm_app cannot delete bill_lines: update the recomputed lines in place, add the missing ones, zero the rest. */
  private async rewriteDraft(
    tx: Tx,
    orgId: string,
    f: Extract<MoveOutPlan['finalBill'], { mode: 'rewrite' }>,
  ): Promise<void> {
    const remaining = [...f.existing];
    const take = (kind: string, label: string): DraftLine | undefined => {
      const i = remaining.findIndex((l) => l.kind === kind && (kind !== 'fixed_charge' || l.label === label));
      return i >= 0 ? remaining.splice(i, 1)[0] : undefined;
    };
    for (const line of f.lines) {
      const meta = lineMeta(line.kind, f) as Prisma.InputJsonValue;
      const existing = take(line.kind, line.label);
      if (existing) {
        await tx.billLine.update({
          where: { id: existing.id },
          data: { label: line.label, amountPoisha: BigInt(line.amountPoisha), meta },
        });
      } else {
        await tx.billLine.create({
          data: {
            orgId,
            billId: f.billId,
            kind: line.kind,
            label: line.label,
            amountPoisha: BigInt(line.amountPoisha),
            meta,
          },
        });
      }
    }
    for (const stale of remaining) {
      await tx.billLine.update({ where: { id: stale.id }, data: { amountPoisha: 0n } });
    }
  }
}
