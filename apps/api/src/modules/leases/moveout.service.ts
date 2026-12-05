import crypto from 'node:crypto';
import { DomainError, computeMoveOutSettlement, electricityCharge, prorationFactor } from '@bm/domain';
import type { EndLeaseInput, GiveNoticeInput, LeaseSettlement } from '@bm/shared/api/leases';
import type { Db, TenantCtx, Tx } from '../../config/db';
import type { Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { ApiError } from '../../lib/ApiError';
import { clock, getDhakaDateString } from '../../lib/clock';
import { leaveBuildingRooms, leaveOrgRoom } from '../../realtime/emit';
import { computeDueDate, resolvePreviousReading } from '../billing/billing.service';

export type MoveOutEnv = Pick<Env, 'APP_ENV' | 'STORAGE_DRIVER'>;

const LIVE_STATUSES = ['pending', 'active', 'notice'] as const;

/** Bill line kinds the move-out recomputes; anything else on a draft (adjustments) is kept and counted. */
const RECOMPUTED_KINDS = new Set(['rent', 'fixed_charge', 'electricity']);

interface DraftLine {
  id: string;
  kind: string;
  label: string;
  amountPoisha: number;
}

type Meta = Record<string, unknown>;
type BillLineOut = { kind: 'rent' | 'fixed_charge' | 'electricity'; label: string; amountPoisha: number };

interface Plan {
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
  /** What to do with the bill of the move-out month. `lines` are the recomputed lines to persist. */
  finalBill:
    | {
        mode: 'create';
        lines: BillLineOut[];
        totalPoisha: number;
        factor: number;
        electricityMeta: Meta | null;
      }
    | {
        mode: 'rewrite';
        billId: string;
        lines: BillLineOut[];
        totalPoisha: number;
        factor: number;
        electricityMeta: Meta | null;
        existing: DraftLine[];
      }
    | { mode: 'none' };
  periodMonth: string;
  depositHeld: number;
  moveOutReading: number | null;
}

function dateStr(d: Date | string): string {
  return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
}

function utcDate(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function lineMeta(kind: string, f: { factor: number; electricityMeta: Meta | null }): Meta {
  if (kind === 'electricity') return f.electricityMeta ?? {};
  return f.factor < 1 ? { factor: f.factor } : {};
}

function badInput(path: string, message: string): ApiError {
  return ApiError.validation([{ path, message }]);
}

/**
 * Move-out (V15): give notice, preview the Rule 7 settlement, end the lease with the prorated final bill,
 * deposit entries, tenant removal, outbox rows and a settlement PDF job, all in one transaction.
 */
export class MoveOutService {
  constructor(
    private readonly prisma: Db,
    private readonly env: MoveOutEnv = { APP_ENV: 'dev', STORAGE_DRIVER: 'local' },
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
    const orgId = ctx.orgId!;

    const result = await this.prisma.$tx(ctx, async (tx) => {
      await this.lockLease(tx, orgId, leaseId);
      this.requireLandlord(ctx);

      const plan = await this.buildPlan(tx, orgId, leaseId, input.moveOutDate, input.moveOutReading);
      const { settlement } = plan;
      const now = clock.now();

      // 1. The prorated final bill of the move-out month, issued (credit is settled by Rule 7, not applied here).
      if (plan.finalBill.mode === 'create') {
        const bill = await tx.bill.create({
          data: {
            orgId,
            leaseId,
            periodMonth: utcDate(plan.periodMonth),
            dueDate: computeDueDate(plan.periodMonth, plan.lease.dueDay),
            status: 'issued',
            needsReading: false,
            totalPoisha: BigInt(plan.finalBill.totalPoisha),
            paidPoisha: 0n,
            issuedAt: now,
            issuedBy: ctx.userId,
          },
        });
        const createFinal = plan.finalBill;
        await tx.billLine.createMany({
          data: createFinal.lines.map((l) => ({
            orgId,
            billId: bill.id,
            kind: l.kind,
            label: l.label,
            amountPoisha: BigInt(l.amountPoisha),
            meta: lineMeta(l.kind, createFinal) as Prisma.InputJsonValue,
          })),
        });
        settlement.finalBill!.billId = bill.id;
      } else if (plan.finalBill.mode === 'rewrite') {
        await this.rewriteDraft(tx, orgId, plan.finalBill);
        await tx.bill.update({
          where: { id: plan.finalBill.billId },
          data: {
            status: 'issued',
            needsReading: false,
            totalPoisha: BigInt(plan.finalBill.totalPoisha),
            issuedAt: now,
            issuedBy: ctx.userId,
          },
        });
        settlement.finalBill!.billId = plan.finalBill.billId;
      }

      // 2. Deposit ledger: apply what the dues need, refund the rest. History only, nothing is edited.
      const applied = Math.min(plan.depositHeld, settlement.totalDuesPoisha);
      const refunded = plan.depositHeld - applied;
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

      // 3. The settlement PDF placeholder (the worker renders it) and the outbox rows.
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

      // 4. The lease itself.
      await tx.lease.update({
        where: { id: leaseId },
        data: {
          status: settlement.leaseStatus,
          endDate: utcDate(input.moveOutDate),
          moveOutReading: plan.moveOutReading,
          settlementJson: { ...settlement, fileId } as unknown as Prisma.InputJsonValue,
        },
      });

      // 5. Former tenants lose their membership unless they live on in another lease of this organisation.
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
    });

    // Realtime goes out only after the commit (#40): a former tenant stops getting building and request events.
    for (const userId of result.leaveBuildingUserIds) {
      await leaveBuildingRooms(userId, [result.buildingId], result.requestIds);
    }
    for (const userId of result.removedUserIds) {
      await leaveOrgRoom(userId, result.orgId);
    }

    return result.body;
  }

  // ── helpers ───────────────────────────────────────────────────────────────────────────────────────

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
  private async buildPlan(
    tx: Tx,
    orgId: string,
    leaseId: string,
    moveOutDate: string,
    moveOutReading: number | undefined,
  ): Promise<Plan> {
    const lease = await tx.lease.findFirst({
      where: { id: leaseId, orgId },
      include: { unit: { include: { building: true } }, charges: true },
    });
    if (!lease) throw ApiError.notFound('Lease not found');
    if (lease.status !== 'active' && lease.status !== 'notice') {
      throw ApiError.conflict('Only an active lease, or one on notice, can be settled');
    }
    const startDate = dateStr(lease.startDate);
    if (moveOutDate < startDate) {
      throw badInput('moveOutDate', 'Move-out date cannot be before the lease start date');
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

    let depositHeld = 0;
    for (const d of depositEntries) {
      if (d.kind === 'received') depositHeld += Number(d.amountPoisha);
      else depositHeld -= Number(d.amountPoisha);
    }
    const credit = Math.max(Number(creditAgg._sum.amountPoisha ?? 0n), 0);

    const unpaidBills = bills
      .filter((b) => (b.status === 'issued' || b.status === 'partially_paid') && b.totalPoisha > b.paidPoisha)
      .map((b) => ({
        billId: b.id,
        periodMonth: dateStr(b.periodMonth),
        balancePoisha: Number(b.totalPoisha - b.paidPoisha),
      }));

    const monthBill = bills.find((b) => dateStr(b.periodMonth) === periodMonth);
    const billsFinalMonth = !monthBill || monthBill.status === 'draft';

    // Electricity of the final month (submeter units): the move-out reading against the previous one.
    let electricityPoisha = 0;
    let electricityMeta: Meta | null = null;
    if (lease.unit.electricityMode === 'submeter') {
      if (billsFinalMonth && moveOutReading === undefined) {
        throw badInput('moveOutReading', 'The meter reading at move-out is required for this unit');
      }
      if (billsFinalMonth && moveOutReading !== undefined) {
        const prev = await resolvePreviousReading(
          tx,
          orgId,
          lease.unitId,
          periodDate,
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
    }

    // A draft keeps any lines that are not recomputed (adjustments); they count as dues or credit.
    const draftLines: DraftLine[] =
      monthBill?.status === 'draft'
        ? monthBill.lines.map((l) => ({
            id: l.id,
            kind: l.kind,
            label: l.label,
            amountPoisha: Number(l.amountPoisha),
          }))
        : [];
    const extras = draftLines.filter((l) => !RECOMPUTED_KINDS.has(l.kind));
    const extrasNet = extras.reduce((sum, l) => sum + l.amountPoisha, 0);

    const unpaidList = unpaidBills.map((b) => b.balancePoisha);
    const moveInDate = startDate.slice(0, 7) === periodMonth.slice(0, 7) ? startDate : undefined;

    let settlement: LeaseSettlement;
    let finalBill: Plan['finalBill'] = { mode: 'none' };

    if (billsFinalMonth) {
      const r = computeMoveOutSettlement({
        periodMonth,
        moveOutDate,
        moveInDate,
        monthlyRentPoisha: Number(lease.monthlyRentPoisha),
        fixedCharges: lease.charges.map((c) => ({ name: c.name, amountPoisha: Number(c.amountPoisha) })),
        electricityPoisha,
        depositPoisha: Math.max(depositHeld, 0),
        unpaidBalancesPoisha: extrasNet > 0 ? [...unpaidList, extrasNet] : unpaidList,
        creditPoisha: credit + (extrasNet < 0 ? -extrasNet : 0),
      });
      const lines = [
        ...r.finalBill.lines,
        ...extras.map((l) => ({
          kind: (l.amountPoisha < 0 ? 'discount' : 'adjustment') as 'discount' | 'adjustment',
          label: l.label,
          amountPoisha: l.amountPoisha,
        })),
      ];
      const billBody = {
        billId: null as string | null,
        lines,
        totalPoisha: r.finalBill.totalPoisha + extrasNet,
      };
      settlement = {
        moveOutDate,
        finalBill: billBody,
        unpaidBills,
        totalDuesPoisha: r.totalDuesPoisha + (extrasNet < 0 ? extrasNet : 0),
        depositHeldPoisha: depositHeld,
        creditPoisha: credit,
        settlementPoisha: r.settlementPoisha,
        refundPoisha: r.refundPoisha,
        amountOwedPoisha: r.amountOwedPoisha,
        outcome: r.outcome,
        leaseStatus: r.leaseStatus,
      };
      const factor = prorationFactor({ periodMonth, moveInDate, moveOutDate });
      const persist = {
        lines: r.finalBill.lines,
        totalPoisha: billBody.totalPoisha,
        factor,
        electricityMeta,
      };
      finalBill = monthBill
        ? {
            mode: 'rewrite',
            billId: monthBill.id,
            existing: draftLines.filter((l) => RECOMPUTED_KINDS.has(l.kind)),
            ...persist,
          }
        : { mode: 'create', ...persist };
    } else {
      const total = unpaidList.reduce((s, b) => s + b, 0);
      const settlementPoisha = Math.max(depositHeld, 0) - total + credit;
      settlement = {
        moveOutDate,
        finalBill: null,
        unpaidBills,
        totalDuesPoisha: total,
        depositHeldPoisha: depositHeld,
        creditPoisha: credit,
        settlementPoisha,
        refundPoisha: Math.max(settlementPoisha, 0),
        amountOwedPoisha: Math.max(-settlementPoisha, 0),
        outcome: settlementPoisha > 0 ? 'refund' : settlementPoisha < 0 ? 'tenant_owes' : 'even',
        leaseStatus: settlementPoisha < 0 ? 'ended_with_dues' : 'ended',
      };
    }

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
      depositHeld: Math.max(depositHeld, 0),
      moveOutReading: moveOutReading ?? null,
    };
  }

  /** bm_app cannot delete bill_lines: update the recomputed lines in place, add the missing ones, zero the rest. */
  private async rewriteDraft(
    tx: Tx,
    orgId: string,
    f: Extract<Plan['finalBill'], { mode: 'rewrite' }>,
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
