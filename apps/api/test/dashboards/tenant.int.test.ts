import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn } from '../helpers/roles';
import { buildWorld, type World } from './world';

/**
 * V14 R4: GET /api/dashboard/tenant (tenant only; own lease only)
 *   200 { data: {
 *     dues: { totalPoisha, billCount, nextDueDate: 'YYYY-MM-DD' | null, overdue: boolean },
 *            // over the tenant's own live leases: bills issued/partially_paid; totalPoisha = Σ(total - paid);
 *            // nextDueDate = the earliest due_date among them; overdue = nextDueDate < today (Dhaka)
 *     latestNotice: { id, title, buildingId, createdAt } | null,
 *            // newest visible notice (not deleted, not expired) of the buildings of the tenant's live leases
 *     openRequests: [{ id, title, status, priority }]   // requests on the tenant's own lease(s), status open/assigned/in_progress
 *   } }
 * Pinned today = 2026-03-20. See world.ts.
 */
describe('V14: GET /api/dashboard/tenant (R4)', () => {
  let ctx: TestCtx;
  let w: World;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    w = await buildWorld(ctx);
  });

  it('t1 (L1 in Villa): dues, earliest due date, overdue, latest notice, own open requests', async () => {
    const res = await w.t1.agent.get('/api/dashboard/tenant');
    expect(res.status).toBe(200);
    const d = res.body.data;
    // L1 unpaid bills: Feb 1,500,000-400,000 = 1,100,000 plus Mar 1,500,000 = 2,600,000 (Apr is a draft, Sep is paid)
    expect(d.dues).toEqual({
      totalPoisha: 2_600_000,
      billCount: 2,
      nextDueDate: '2026-02-10',
      overdue: true,
    });
    // Notices of Villa: n1 (03-01), n2 (03-15) visible; n3 deleted, n4 expired, n5 is Tower => latest is n2
    expect(d.latestNotice).toMatchObject({ id: w.notices['n2'], title: 'Gate repainting', buildingId: w.b1 });
    // Requests on L1: R1 (open), R10 (in_progress); R7 closed; R2/R3 belong to other leases
    expect(d.openRequests.map((r: { id: string }) => r.id).sort()).toEqual(
      [w.requests['r1']!, w.requests['r10']!].sort(),
    );
  });

  it('t2 (L4 in Tower): own numbers only, not overdue', async () => {
    const res = await w.t2.agent.get('/api/dashboard/tenant');
    expect(res.status).toBe(200);
    const d = res.body.data;
    // L4: Mar issued 1,000,000, due 2026-03-25 (today is 03-20) => not overdue
    expect(d.dues).toEqual({
      totalPoisha: 1_000_000,
      billCount: 1,
      nextDueDate: '2026-03-25',
      overdue: false,
    });
    expect(d.latestNotice).toMatchObject({ id: w.notices['n5'], title: 'Lift service' });
    // R4 resolved and R5 closed are not open
    expect(d.openRequests).toEqual([]);
  });

  it('a tenant with no live lease gets an empty dashboard (200), not an error', async () => {
    const loner = await actorIn(ctx, w.orgA.id, 'tenant');
    const res = await loner.agent.get('/api/dashboard/tenant');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      dues: { totalPoisha: 0, billCount: 0, nextDueDate: null, overdue: false },
      latestNotice: null,
      openRequests: [],
    });
  });

  it("a member of org B cannot read org A's dashboard: org B's landlord with org A header is 404", async () => {
    expect((await w.t1.agent.get('/api/dashboard/tenant')).status).toBe(200); // control
    const res = await w.landlordB.agent.get('/api/dashboard/tenant').set('X-Org-Id', w.orgA.id);
    expect(res.status).toBe(404);
  });

  it('roles: landlord 403, caretaker 403', async () => {
    for (const a of [w.landlord, w.ct1]) {
      const res = await a.agent.get('/api/dashboard/tenant');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
  });
});
