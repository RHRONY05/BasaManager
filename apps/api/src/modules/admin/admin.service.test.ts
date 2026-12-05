import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import type { Db } from '../../config/db';
import { AdminService } from './admin.service';

const ADMIN_ID = 'a0000000-0000-4000-8000-000000000001';
const ORG_ID = 'b0000000-0000-4000-8000-000000000001';
const LANDLORD_ID = 'c0000000-0000-4000-8000-000000000001';

describe('AdminService', () => {
  it('lists orgs from admin_org_overview with exact keys and keyset cursor pagination', async () => {
    const created1 = new Date('2026-03-20T10:00:00.000Z');
    const created2 = new Date('2026-03-19T10:00:00.000Z');
    const mockTx = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          id: ORG_ID,
          name: 'Alpha Homes',
          slug: 'alpha-homes',
          status: 'active',
          is_demo: false,
          created_at: created1,
          building_count: 1,
          unit_count: 2,
          active_lease_count: 1,
          member_count: 2,
        },
        {
          id: 'b0000000-0000-4000-8000-000000000002',
          name: 'Beta Towers',
          slug: 'beta-towers',
          status: 'suspended',
          is_demo: true,
          created_at: created2,
          building_count: 0,
          unit_count: 0,
          active_lease_count: 0,
          member_count: 1,
        },
      ]),
    };
    const db = { $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)) } as unknown as Db;

    const service = new AdminService(db);
    const page1 = await service.listOrgs(ADMIN_ID, { limit: 1, q: 'alpha' });

    expect(page1.items).toEqual([
      {
        id: ORG_ID,
        name: 'Alpha Homes',
        slug: 'alpha-homes',
        status: 'active',
        isDemo: false,
        createdAt: '2026-03-20T10:00:00.000Z',
        buildingCount: 1,
        unitCount: 2,
        activeLeaseCount: 1,
        memberCount: 2,
      },
    ]);
    expect(page1.nextCursor).toBeTruthy();

    await expect(service.listOrgs(ADMIN_ID, { cursor: 'not-valid-base64', limit: 25 })).rejects.toMatchObject(
      {
        code: ErrorCode.VALIDATION_FAILED,
        status: 400,
      },
    );
  });

  it('suspends an active org atomically and queues org.suspended outbox to active landlord', async () => {
    const update = vi.fn().mockResolvedValue({});
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const mockTx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValue([
          { id: ORG_ID, name: 'Gamma Estates', status: 'active', created_by: LANDLORD_ID },
        ]),
      organization: { update },
      outboxMessage: { createMany },
    };
    const db = { $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)) } as unknown as Db;

    const service = new AdminService(db);
    const result = await service.suspendOrg(ADMIN_ID, ORG_ID, { reason: 'Unpaid subscription' });

    expect(result).toEqual({ id: ORG_ID, status: 'suspended' });
    expect(update).toHaveBeenCalledWith({
      where: { id: ORG_ID },
      data: { status: 'suspended' },
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          // admin context has no org: the row is org-less and names the target in the payload
          orgId: null,
          type: 'org.suspended',
          payload: {
            orgId: ORG_ID,
            reason: 'Unpaid subscription',
            orgName: 'Gamma Estates',
            recipientUserIds: [LANDLORD_ID],
          },
        },
      ],
    });
  });

  it('rejects duplicate suspend and invalid reactivate with 409 INVALID_TRANSITION, and missing org with 404', async () => {
    const mockTxSuspended = {
      $queryRaw: vi
        .fn()
        .mockResolvedValue([
          { id: ORG_ID, name: 'Gamma Estates', status: 'suspended', created_by: LANDLORD_ID },
        ]),
    };
    const dbSuspended = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTxSuspended)),
    } as unknown as Db;
    const svcSuspended = new AdminService(dbSuspended);

    await expect(svcSuspended.suspendOrg(ADMIN_ID, ORG_ID, { reason: 'Duplicate' })).rejects.toMatchObject({
      code: ErrorCode.INVALID_TRANSITION,
      status: 409,
    });

    const mockTxActive = {
      $queryRaw: vi
        .fn()
        .mockResolvedValue([
          { id: ORG_ID, name: 'Gamma Estates', status: 'active', created_by: LANDLORD_ID },
        ]),
    };
    const dbActive = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTxActive)),
    } as unknown as Db;
    const svcActive = new AdminService(dbActive);

    await expect(svcActive.reactivateOrg(ADMIN_ID, ORG_ID)).rejects.toMatchObject({
      code: ErrorCode.INVALID_TRANSITION,
      status: 409,
    });

    const mockTxMissing = { $queryRaw: vi.fn().mockResolvedValue([]) };
    const dbMissing = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTxMissing)),
    } as unknown as Db;
    const svcMissing = new AdminService(dbMissing);

    await expect(svcMissing.suspendOrg(ADMIN_ID, ORG_ID, { reason: 'Missing org' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      status: 404,
    });
  });

  it('reactivates a suspended org cleanly without queued emails', async () => {
    const update = vi.fn().mockResolvedValue({});
    const mockTx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValue([
          { id: ORG_ID, name: 'Gamma Estates', status: 'suspended', created_by: LANDLORD_ID },
        ]),
      organization: { update },
    };
    const db = { $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn(mockTx)) } as unknown as Db;

    const service = new AdminService(db);
    const result = await service.reactivateOrg(ADMIN_ID, ORG_ID, 'Paid up');
    expect(result).toEqual({ id: ORG_ID, status: 'active' });
    expect(update).toHaveBeenCalledWith({
      where: { id: ORG_ID },
      data: { status: 'active' },
    });
  });

  it('aggregates health items and counts from admin views', async () => {
    const at = new Date('2026-03-20T05:00:00.000Z');
    const finished = new Date('2026-03-20T05:01:00.000Z');
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ orgs: 3, suspended_orgs: 1 }])
      .mockResolvedValueOnce([{ pending: 2n, failed: 1n }])
      .mockResolvedValueOnce([
        {
          kind: 'job_run',
          id: '10000000-0000-4000-8000-000000000001',
          org_id: null,
          name: 'generateBills',
          status: 'ok',
          attempts: null,
          at,
          finished_at: finished,
        },
      ])
      .mockResolvedValueOnce([
        {
          kind: 'outbox_failed',
          id: '20000000-0000-4000-8000-000000000001',
          org_id: ORG_ID,
          name: 'bill.issued',
          status: 'failed',
          attempts: 5,
          at,
          finished_at: null,
        },
        {
          kind: 'intent_flagged',
          id: '30000000-0000-4000-8000-000000000001',
          org_id: ORG_ID,
          name: 'payment_intent',
          status: 'flagged',
          attempts: null,
          at,
          finished_at: null,
        },
        {
          kind: 'intent_stuck',
          id: '40000000-0000-4000-8000-000000000001',
          org_id: ORG_ID,
          name: 'payment_intent',
          status: 'initiated',
          attempts: null,
          at,
          finished_at: null,
        },
      ]);

    const db = {
      $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn({ $queryRaw: queryRaw })),
    } as unknown as Db;

    const service = new AdminService(db);
    const health = await service.getHealth(ADMIN_ID);

    expect(health.jobRuns).toHaveLength(1);
    expect(health.failedOutbox).toHaveLength(1);
    expect(health.flaggedIntents).toHaveLength(1);
    expect(health.stuckIntents).toHaveLength(1);
    expect(health.counts).toEqual({
      orgs: 3,
      suspendedOrgs: 1,
      outboxPending: 2,
      outboxFailed: 1,
    });
  });

  it('every transaction the admin service opens is an org-less admin context (03-DATABASE admin context)', async () => {
    const orgRow = [{ id: ORG_ID, name: 'Gamma Estates', status: 'active', created_by: LANDLORD_ID }];
    const suspendedRow = [{ ...orgRow[0]!, status: 'suspended' }];
    const calls: unknown[] = [];
    const mk = (rows: unknown[]) =>
      ({
        $tx: vi.fn().mockImplementation(async (ctx, fn) => {
          calls.push(ctx);
          return fn({
            $queryRaw: vi.fn().mockResolvedValue(rows),
            organization: { update: vi.fn() },
            outboxMessage: { createMany: vi.fn() },
          });
        }),
      }) as unknown as Db;

    await new AdminService(mk([])).listOrgs(ADMIN_ID, { limit: 5 });
    await new AdminService(mk(orgRow)).suspendOrg(ADMIN_ID, ORG_ID, { reason: 'Terms violation' });
    await new AdminService(mk(suspendedRow)).reactivateOrg(ADMIN_ID, ORG_ID);
    await new AdminService(mk([{ orgs: 1, suspended_orgs: 0, pending: 0n, failed: 0n }]))
      .getHealth(ADMIN_ID)
      .catch(() => undefined);

    expect(calls.length).toBeGreaterThanOrEqual(4);
    for (const ctx of calls) {
      expect(ctx).toEqual({ orgId: null, userId: ADMIN_ID, role: null, isAdmin: true });
    }
  });
});
