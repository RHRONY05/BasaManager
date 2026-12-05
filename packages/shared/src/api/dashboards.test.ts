import { describe, expect, it } from 'vitest';
import {
  caretakerDashboardResponseSchema,
  landlordDashboardQuerySchema,
  landlordDashboardResponseSchema,
  tenantDashboardResponseSchema,
} from './dashboards';

describe('shared dashboards schemas', () => {
  it('accepts valid landlord month query or omitted month', () => {
    expect(landlordDashboardQuerySchema.parse({})).toEqual({});
    expect(landlordDashboardQuerySchema.parse({ month: '2026-03' })).toEqual({ month: '2026-03' });
  });

  it('rejects malformed landlord month query strings', () => {
    for (const month of ['2026-13', '2026-00', '2026-3', 'march', '2026-03-01', '']) {
      expect(landlordDashboardQuerySchema.safeParse({ month }).success).toBe(false);
    }
  });

  it('validates landlord, caretaker, and tenant dashboard response envelopes', () => {
    const landlord = landlordDashboardResponseSchema.safeParse({
      data: {
        month: '2026-03',
        billedPoisha: 4_500_000,
        collectedPoisha: 1_300_000,
        outstandingPoisha: 4_300_000,
        overdueCount: 3,
        occupancy: { occupiedUnits: 5, totalUnits: 6 },
        openRequests: { urgent: 2, normal: 2, low: 1, total: 5 },
        history: [{ month: '2026-03', billedPoisha: 4_500_000, collectedPoisha: 1_300_000 }],
      },
    });
    expect(landlord.success).toBe(true);

    const caretaker = caretakerDashboardResponseSchema.safeParse({
      data: {
        readingsMissing: 2,
        pendingClaims: 1,
        myRequests: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            title: 'Leak',
            status: 'assigned',
            priority: 'urgent',
            buildingId: '00000000-0000-4000-8000-000000000002',
          },
        ],
      },
    });
    expect(caretaker.success).toBe(true);

    const tenant = tenantDashboardResponseSchema.safeParse({
      data: {
        dues: { totalPoisha: 0, billCount: 0, nextDueDate: null, overdue: false },
        latestNotice: null,
        openRequests: [],
      },
    });
    expect(tenant.success).toBe(true);
  });
});
