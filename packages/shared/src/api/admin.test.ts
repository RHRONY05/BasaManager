import { describe, expect, it } from 'vitest';
import {
  adminHealthResponseSchema,
  adminOrgsQuerySchema,
  adminOrgsResponseSchema,
  adminOrgStatusResponseSchema,
  reactivateOrgRequestSchema,
  suspendOrgRequestSchema,
} from './admin';

const VALID_UUID = '00000000-0000-4000-8000-000000000001';

describe('shared admin schemas', () => {
  it('validates admin orgs query with defaults and search string', () => {
    expect(adminOrgsQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(adminOrgsQuerySchema.parse({ q: '  alpha ', limit: '10' })).toEqual({ q: 'alpha', limit: 10 });
  });

  it('enforces suspend reason bounds and optional reactivate body', () => {
    expect(suspendOrgRequestSchema.safeParse({ reason: 'Unpaid subscription' }).success).toBe(true);
    for (const body of [
      {},
      { reason: '' },
      { reason: 'ab' },
      { reason: '   ' },
      { reason: 'x'.repeat(501) },
    ]) {
      expect(suspendOrgRequestSchema.safeParse(body).success).toBe(false);
    }
    expect(reactivateOrgRequestSchema.parse(undefined)).toEqual({});
    expect(reactivateOrgRequestSchema.parse({})).toEqual({});
    expect(reactivateOrgRequestSchema.parse({ reason: 'Paid up' })).toEqual({ reason: 'Paid up' });
  });

  it('validates admin org list, status, and health responses', () => {
    expect(
      adminOrgsResponseSchema.safeParse({
        data: [
          {
            id: VALID_UUID,
            name: 'Alpha',
            slug: 'alpha',
            status: 'active',
            isDemo: false,
            createdAt: '2026-03-01T00:00:00.000Z',
            buildingCount: 1,
            unitCount: 2,
            activeLeaseCount: 1,
            memberCount: 2,
          },
        ],
        page: { nextCursor: null },
      }).success,
    ).toBe(true);

    expect(
      adminOrgStatusResponseSchema.safeParse({
        data: { id: VALID_UUID, status: 'suspended' },
      }).success,
    ).toBe(true);

    expect(
      adminHealthResponseSchema.safeParse({
        data: {
          jobRuns: [
            {
              id: VALID_UUID,
              orgId: null,
              name: 'generateBills',
              status: 'ok',
              attempts: null,
              at: '2026-03-20T00:00:00.000Z',
              finishedAt: '2026-03-20T00:00:01.000Z',
            },
          ],
          failedOutbox: [],
          flaggedIntents: [],
          stuckIntents: [],
          counts: { orgs: 1, suspendedOrgs: 0, outboxPending: 0, outboxFailed: 0 },
        },
      }).success,
    ).toBe(true);
  });
});
