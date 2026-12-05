import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db, TenantCtx } from '../../config/db';
import { clock } from '../../lib/clock';
import { DashboardsService } from './dashboards.service';

const CTX: TenantCtx = {
  orgId: 'a0000000-0000-4000-8000-000000000001',
  userId: 'b0000000-0000-4000-8000-000000000001',
  role: 'landlord',
  isAdmin: false,
};

afterEach(() => {
  clock.reset();
  vi.restoreAllMocks();
});

describe('DashboardsService', () => {
  it('computes landlord metrics, 6-month history across year boundary, and open request priority buckets', async () => {
    clock.set('2026-01-15T18:30:00.000Z'); // 2026-01-16 Asia/Dhaka

    const mockTx = {
      bill: {
        groupBy: vi.fn().mockResolvedValue([
          {
            periodMonth: new Date('2025-11-01T00:00:00.000Z'),
            _sum: { totalPoisha: 900_000n, paidPoisha: 900_000n },
          },
          {
            periodMonth: new Date('2026-01-01T00:00:00.000Z'),
            _sum: { totalPoisha: 1_500_000n, paidPoisha: 500_000n },
          },
        ]),
        aggregate: vi.fn().mockResolvedValue({
          _sum: { totalPoisha: 2_500_000n, paidPoisha: 500_000n },
        }),
        count: vi.fn().mockResolvedValue(2),
      },
      unit: {
        count: vi.fn().mockResolvedValueOnce(8).mockResolvedValueOnce(6),
      },
      maintenanceRequest: {
        groupBy: vi.fn().mockResolvedValue([
          { priority: 'urgent', _count: { _all: 1 } },
          { priority: 'low', _count: { _all: 3 } },
        ]),
      },
    };

    const db = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)),
    } as unknown as Db;

    const service = new DashboardsService(db);
    const result = await service.getLandlordDashboard(CTX);

    expect(result.month).toBe('2026-01');
    expect(result.billedPoisha).toBe(1_500_000);
    expect(result.collectedPoisha).toBe(500_000);
    expect(result.outstandingPoisha).toBe(2_000_000);
    expect(result.overdueCount).toBe(2);
    expect(result.occupancy).toEqual({ occupiedUnits: 6, totalUnits: 8 });
    expect(result.openRequests).toEqual({ urgent: 1, normal: 0, low: 3, total: 4 });
    expect(result.history).toEqual([
      { month: '2025-08', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2025-09', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2025-10', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2025-11', billedPoisha: 900_000, collectedPoisha: 900_000 },
      { month: '2025-12', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2026-01', billedPoisha: 1_500_000, collectedPoisha: 500_000 },
    ]);
  });

  it('returns zeroed caretaker dashboard without extra queries when no buildings are assigned', async () => {
    const unitCount = vi.fn();
    const mockTx = {
      caretakerBuilding: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      unit: { count: unitCount },
    };

    const db = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)),
    } as unknown as Db;

    const service = new DashboardsService({ ...db });
    const res = await service.getCaretakerDashboard({ ...CTX, role: 'caretaker' }, 'mem-c1');

    expect(res).toEqual({ readingsMissing: 0, pendingClaims: 0, myRequests: [] });
    expect(unitCount).not.toHaveBeenCalled();
  });

  it('scopes caretaker counts and requests to assigned buildings', async () => {
    clock.set('2026-03-20T04:00:00.000Z');
    const mockTx = {
      caretakerBuilding: {
        findMany: vi.fn().mockResolvedValue([{ buildingId: 'b1' }]),
      },
      unit: { count: vi.fn().mockResolvedValue(2) },
      payment: { count: vi.fn().mockResolvedValue(1) },
      maintenanceRequest: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: 'r1', title: 'Pump', status: 'assigned', priority: 'urgent', buildingId: 'b1' },
          ]),
      },
    };
    const db = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)),
    } as unknown as Db;

    const service = new DashboardsService(db);
    const res = await service.getCaretakerDashboard({ ...CTX, role: 'caretaker' }, 'mem-c1');
    expect(res).toEqual({
      readingsMissing: 2,
      pendingClaims: 1,
      myRequests: [{ id: 'r1', title: 'Pump', status: 'assigned', priority: 'urgent', buildingId: 'b1' }],
    });
  });

  it('returns empty tenant dashboard when caller has no live lease', async () => {
    const mockTx = {
      leaseTenant: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const db = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)),
    } as unknown as Db;

    const service = new DashboardsService(db);
    const res = await service.getTenantDashboard({ ...CTX, role: 'tenant' }, 'mem-t1');

    expect(res).toEqual({
      dues: { totalPoisha: 0, billCount: 0, nextDueDate: null, overdue: false },
      latestNotice: null,
      openRequests: [],
    });
  });

  it('computes tenant dues, Dhaka overdue flag, latest notice ISO timestamp, and open requests', async () => {
    clock.set('2026-03-20T04:00:00.000Z'); // 2026-03-20 Dhaka
    const createdAt = new Date('2026-03-15T10:00:00.000Z');
    const mockTx = {
      leaseTenant: {
        findMany: vi.fn().mockResolvedValue([{ leaseId: 'l1', lease: { unit: { buildingId: 'b1' } } }]),
      },
      bill: {
        aggregate: vi.fn().mockResolvedValue({
          _sum: { totalPoisha: 1_500_000n, paidPoisha: 400_000n },
          _count: { _all: 2 },
          _min: { dueDate: new Date('2026-03-10T00:00:00.000Z') },
        }),
      },
      notice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'n1',
          title: 'Notice',
          buildingId: 'b1',
          createdAt,
        }),
      },
      maintenanceRequest: {
        findMany: vi.fn().mockResolvedValue([{ id: 'r1', title: 'Tap', status: 'open', priority: 'normal' }]),
      },
    };
    const db = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)),
    } as unknown as Db;

    const service = new DashboardsService(db);
    const res = await service.getTenantDashboard({ ...CTX, role: 'tenant' }, 'mem-t1');
    expect(res).toEqual({
      dues: {
        totalPoisha: 1_100_000,
        billCount: 2,
        nextDueDate: '2026-03-10',
        overdue: true,
      },
      latestNotice: {
        id: 'n1',
        title: 'Notice',
        buildingId: 'b1',
        createdAt: '2026-03-15T10:00:00.000Z',
      },
      openRequests: [{ id: 'r1', title: 'Tap', status: 'open', priority: 'normal' }],
    });
  });
});
