import type {
  CaretakerDashboardDto,
  LandlordDashboardDto,
  LandlordDashboardQuery,
  TenantDashboardDto,
} from '@bm/shared/api/dashboards';
import type { Db, TenantCtx, Tx } from '../../config/db';
import { clock, getDhakaDateString } from '../../lib/clock';

function shiftYearMonth(monthStr: string, deltaMonths: number): string {
  const [yearStr, monthPartStr] = monthStr.split('-');
  const year = Number(yearStr);
  const monthIndex = Number(monthPartStr) - 1;
  const total = year * 12 + monthIndex + deltaMonths;
  const targetYear = Math.floor(total / 12);
  const targetMonth = ((total % 12) + 12) % 12;
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}`;
}

function buildLastSixMonths(endMonth: string): string[] {
  const months: string[] = [];
  for (let offset = -5; offset <= 0; offset++) {
    months.push(shiftYearMonth(endMonth, offset));
  }
  return months;
}

function toUtcDate(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00.000Z`);
}

export class DashboardsService {
  constructor(private readonly prisma: Db) {}

  async getLandlordDashboard(
    ctx: TenantCtx,
    query: LandlordDashboardQuery = {},
  ): Promise<LandlordDashboardDto> {
    const todayDhaka = getDhakaDateString(clock.now());
    const targetMonth = query.month ?? todayDhaka.slice(0, 7);
    const months = buildLastSixMonths(targetMonth);
    const startMonthDate = toUtcDate(`${months[0]!}-01`);
    const endMonthDate = toUtcDate(`${targetMonth}-01`);
    const todayDate = toUtcDate(todayDhaka);

    return this.prisma.$tx(ctx, async (tx: Tx) => {
      const [monthlyGroups, openBillAgg, overdueCount, totalUnits, occupiedUnits, requestGroups] =
        await Promise.all([
          tx.bill.groupBy({
            by: ['periodMonth'],
            where: {
              orgId: ctx.orgId!,
              periodMonth: { gte: startMonthDate, lte: endMonthDate },
              status: { in: ['issued', 'partially_paid', 'paid'] },
            },
            _sum: {
              totalPoisha: true,
              paidPoisha: true,
            },
          }),
          tx.bill.aggregate({
            where: {
              orgId: ctx.orgId!,
              status: { in: ['issued', 'partially_paid'] },
            },
            _sum: {
              totalPoisha: true,
              paidPoisha: true,
            },
          }),
          tx.bill.count({
            where: {
              orgId: ctx.orgId!,
              status: { in: ['issued', 'partially_paid'] },
              dueDate: { lt: todayDate },
            },
          }),
          tx.unit.count({
            where: {
              orgId: ctx.orgId!,
              archivedAt: null,
            },
          }),
          tx.unit.count({
            where: {
              orgId: ctx.orgId!,
              archivedAt: null,
              leases: {
                some: {
                  status: { in: ['active', 'notice'] },
                },
              },
            },
          }),
          tx.maintenanceRequest.groupBy({
            by: ['priority'],
            where: {
              orgId: ctx.orgId!,
              status: { in: ['open', 'assigned', 'in_progress'] },
            },
            _count: {
              _all: true,
            },
          }),
        ]);

      const totalsByMonth = new Map<string, { billedPoisha: number; collectedPoisha: number }>();
      for (const row of monthlyGroups) {
        const key = row.periodMonth.toISOString().slice(0, 7);
        totalsByMonth.set(key, {
          billedPoisha: Number(row._sum.totalPoisha ?? 0),
          collectedPoisha: Number(row._sum.paidPoisha ?? 0),
        });
      }

      const history = months.map((m) => {
        const entry = totalsByMonth.get(m);
        return {
          month: m,
          billedPoisha: entry?.billedPoisha ?? 0,
          collectedPoisha: entry?.collectedPoisha ?? 0,
        };
      });

      const currentTotals = totalsByMonth.get(targetMonth);
      const outstandingPoisha =
        Number(openBillAgg._sum.totalPoisha ?? 0) - Number(openBillAgg._sum.paidPoisha ?? 0);

      const openRequests = {
        urgent: 0,
        normal: 0,
        low: 0,
        total: 0,
      };
      for (const group of requestGroups) {
        const count = group._count._all;
        if (group.priority === 'urgent') openRequests.urgent = count;
        else if (group.priority === 'normal') openRequests.normal = count;
        else if (group.priority === 'low') openRequests.low = count;
        openRequests.total += count;
      }

      return {
        month: targetMonth,
        billedPoisha: currentTotals?.billedPoisha ?? 0,
        collectedPoisha: currentTotals?.collectedPoisha ?? 0,
        outstandingPoisha,
        overdueCount,
        occupancy: {
          occupiedUnits,
          totalUnits,
        },
        openRequests,
        history,
      };
    });
  }

  async getCaretakerDashboard(ctx: TenantCtx, membershipId: string): Promise<CaretakerDashboardDto> {
    const todayDhaka = getDhakaDateString(clock.now());
    const currentMonthDate = toUtcDate(`${todayDhaka.slice(0, 7)}-01`);

    return this.prisma.$tx(ctx, async (tx: Tx) => {
      const assignedBuildings = await tx.caretakerBuilding.findMany({
        where: {
          orgId: ctx.orgId!,
          membershipId,
        },
        select: { buildingId: true },
      });

      const buildingIds = assignedBuildings.map((b) => b.buildingId);
      if (buildingIds.length === 0) {
        return {
          readingsMissing: 0,
          pendingClaims: 0,
          myRequests: [],
        };
      }

      const [readingsMissing, pendingClaims, myRequests] = await Promise.all([
        tx.unit.count({
          where: {
            orgId: ctx.orgId!,
            buildingId: { in: buildingIds },
            archivedAt: null,
            electricityMode: 'submeter',
            leases: {
              some: {
                status: { in: ['active', 'notice'] },
              },
            },
            meterReadings: {
              none: {
                periodMonth: currentMonthDate,
              },
            },
          },
        }),
        tx.payment.count({
          where: {
            orgId: ctx.orgId!,
            status: 'pending_claim',
            lease: {
              unit: {
                buildingId: { in: buildingIds },
              },
            },
          },
        }),
        tx.maintenanceRequest.findMany({
          where: {
            orgId: ctx.orgId!,
            buildingId: { in: buildingIds },
            assignedTo: membershipId,
            status: { in: ['open', 'assigned', 'in_progress'] },
          },
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            buildingId: true,
          },
          orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
        }),
      ]);

      return {
        readingsMissing,
        pendingClaims,
        myRequests: myRequests.map((req) => ({
          id: req.id,
          title: req.title,
          status: req.status,
          priority: req.priority,
          buildingId: req.buildingId,
        })),
      };
    });
  }

  async getTenantDashboard(ctx: TenantCtx, membershipId: string): Promise<TenantDashboardDto> {
    const now = clock.now();
    const todayDhaka = getDhakaDateString(now);

    return this.prisma.$tx(ctx, async (tx: Tx) => {
      const liveLeases = await tx.leaseTenant.findMany({
        where: {
          orgId: ctx.orgId!,
          membershipId,
          lease: {
            status: { in: ['active', 'notice'] },
          },
        },
        select: {
          leaseId: true,
          lease: {
            select: {
              unit: {
                select: {
                  buildingId: true,
                },
              },
            },
          },
        },
      });

      if (liveLeases.length === 0) {
        return {
          dues: {
            totalPoisha: 0,
            billCount: 0,
            nextDueDate: null,
            overdue: false,
          },
          latestNotice: null,
          openRequests: [],
        };
      }

      const leaseIds = liveLeases.map((lt) => lt.leaseId);
      const buildingIds = [...new Set(liveLeases.map((lt) => lt.lease.unit.buildingId))];

      const [billAgg, latestNoticeRow, openRequests] = await Promise.all([
        tx.bill.aggregate({
          where: {
            orgId: ctx.orgId!,
            leaseId: { in: leaseIds },
            status: { in: ['issued', 'partially_paid'] },
          },
          _sum: {
            totalPoisha: true,
            paidPoisha: true,
          },
          _count: {
            _all: true,
          },
          _min: {
            dueDate: true,
          },
        }),
        tx.notice.findFirst({
          where: {
            orgId: ctx.orgId!,
            buildingId: { in: buildingIds },
            deletedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            title: true,
            buildingId: true,
            createdAt: true,
          },
        }),
        tx.maintenanceRequest.findMany({
          where: {
            orgId: ctx.orgId!,
            leaseId: { in: leaseIds },
            status: { in: ['open', 'assigned', 'in_progress'] },
          },
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
          },
          orderBy: { createdAt: 'desc' },
        }),
      ]);

      const nextDueDate = billAgg._min.dueDate ? billAgg._min.dueDate.toISOString().slice(0, 10) : null;
      const totalPoisha = Number(billAgg._sum.totalPoisha ?? 0) - Number(billAgg._sum.paidPoisha ?? 0);

      return {
        dues: {
          totalPoisha,
          billCount: billAgg._count._all,
          nextDueDate,
          overdue: nextDueDate !== null && nextDueDate < todayDhaka,
        },
        latestNotice: latestNoticeRow
          ? {
              id: latestNoticeRow.id,
              title: latestNoticeRow.title,
              buildingId: latestNoticeRow.buildingId,
              createdAt: latestNoticeRow.createdAt.toISOString(),
            }
          : null,
        openRequests: openRequests.map((req) => ({
          id: req.id,
          title: req.title,
          status: req.status,
          priority: req.priority,
        })),
      };
    });
  }
}
