import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { buildWorld, type World } from './world';

/**
 * V14 R1: GET /api/dashboard/landlord?month=YYYY-MM  (landlord only)
 * Interface (the implementer must match; see "Notes for the implementer" in the V14 brief):
 *   200 { data: {
 *     month: '2026-03',
 *     billedPoisha, collectedPoisha, outstandingPoisha, overdueCount,
 *     occupancy: { occupiedUnits, totalUnits },
 *     openRequests: { urgent, normal, low, total },
 *     history: [{ month, billedPoisha, collectedPoisha }]   // 6 entries, oldest first, the last is `month`
 *   } }
 * Definitions:
 *   billed(month)      = Σ total_poisha of bills of that period_month with status issued/partially_paid/paid
 *                        (draft and void are never billed)
 *   collected(month)   = Σ paid_poisha of those same bills
 *   outstanding        = Σ (total - paid) of ALL issued/partially_paid bills of the org, any period (arrears included)
 *   overdueCount       = number of those bills with due_date < today (Asia/Dhaka)
 *   occupancy          = units not archived / of those, units with a lease in active or notice
 *   openRequests       = requests in status open, assigned or in_progress (resolved and closed are not open)
 *   month omitted      = the current Asia/Dhaka month
 * All money is integer poisha (JSON numbers). See world.ts for the rows.
 */
describe('V14: GET /api/dashboard/landlord (R1)', () => {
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

  it('sanity: agents are still authenticated with the pinned clock', async () => {
    const res = await w.landlord.agent.get('/api/me');
    expect(res.status).toBe(200);
  });

  it('March 2026 figures equal the hand-computed sums', async () => {
    const res = await w.landlord.agent.get('/api/dashboard/landlord?month=2026-03');
    expect(res.status).toBe(200);
    const d = res.body.data;

    // Billed (issued/partially_paid/paid, period 2026-03):
    //   L1 1,500,000 + L2 1,200,000 + L3 800,000 + L4 1,000,000 = 4,500,000
    //   (L5 void 999,999 and L6 draft 700,000 are excluded)
    expect(d.month).toBe('2026-03');
    expect(d.billedPoisha).toBe(4_500_000);

    // Collected = Σ paid_poisha of those bills: 0 + 500,000 + 800,000 + 0 = 1,300,000
    expect(d.collectedPoisha).toBe(1_300_000);

    // Outstanding (all periods, issued + partially_paid):
    //   Feb L1 1,500,000-400,000 = 1,100,000
    //   Mar L1 1,500,000 · Mar L2 1,200,000-500,000 = 700,000 · Mar L4 1,000,000
    //   = 1,100,000 + 1,500,000 + 700,000 + 1,000,000 = 4,300,000   (the paid L3 bill adds nothing)
    expect(d.outstandingPoisha).toBe(4_300_000);

    // Overdue on 2026-03-20: Feb L1 (due 02-10), Mar L1 (03-10), Mar L2 (03-10) = 3; Mar L4 is due 03-25
    expect(d.overdueCount).toBe(3);

    // Units not archived: U1..U6 = 6 (U7 archived). Live lease (active/notice): U1 U2 U3 U4 U6 = 5 (U5 ended)
    expect(d.occupancy).toEqual({ occupiedUnits: 5, totalUnits: 6 });

    // Open requests: urgent R1 + R2 = 2 · normal R3 + R10 = 2 · low R6 = 1 (R4 resolved, R5/R7 closed excluded)
    expect(d.openRequests).toEqual({ urgent: 2, normal: 2, low: 1, total: 5 });
  });

  it('history: the last 6 months oldest first, billed vs collected per month', async () => {
    const res = await w.landlord.agent.get('/api/dashboard/landlord?month=2026-03');
    // Oct, Nov, Dec 2025 have no bills. 2025-09 is outside the window (L1 900,000 paid must not appear).
    // Jan 2026: L2 1,200,000 billed / 1,200,000 collected
    // Feb 2026: L1 1,500,000 + L2 1,200,000 = 2,700,000 billed; 400,000 + 1,200,000 = 1,600,000 collected
    // Mar 2026: 4,500,000 billed / 1,300,000 collected
    expect(res.body.data.history).toEqual([
      { month: '2025-10', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2025-11', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2025-12', billedPoisha: 0, collectedPoisha: 0 },
      { month: '2026-01', billedPoisha: 1_200_000, collectedPoisha: 1_200_000 },
      { month: '2026-02', billedPoisha: 2_700_000, collectedPoisha: 1_600_000 },
      { month: '2026-03', billedPoisha: 4_500_000, collectedPoisha: 1_300_000 },
    ]);
  });

  it('another month: February billed/collected; outstanding and occupancy are "now", not per month', async () => {
    const res = await w.landlord.agent.get('/api/dashboard/landlord?month=2026-02');
    expect(res.status).toBe(200);
    expect(res.body.data.billedPoisha).toBe(2_700_000);
    expect(res.body.data.collectedPoisha).toBe(1_600_000);
    expect(res.body.data.outstandingPoisha).toBe(4_300_000);
    expect(res.body.data.history.at(-1)).toEqual({
      month: '2026-02',
      billedPoisha: 2_700_000,
      collectedPoisha: 1_600_000,
    });
    expect(res.body.data.history[0].month).toBe('2025-09');
    // 2025-09 is the first month of a window ending in Feb: L1 900,000 / 900,000
    expect(res.body.data.history[0]).toEqual({
      month: '2025-09',
      billedPoisha: 900_000,
      collectedPoisha: 900_000,
    });
  });

  it('a month with no bills returns zeros, not an error', async () => {
    const res = await w.landlord.agent.get('/api/dashboard/landlord?month=2024-06');
    expect(res.status).toBe(200);
    expect(res.body.data.billedPoisha).toBe(0);
    expect(res.body.data.collectedPoisha).toBe(0);
    expect(res.body.data.history).toHaveLength(6);
  });

  it('month omitted = the current Asia/Dhaka month (pinned to 2026-03)', async () => {
    const res = await w.landlord.agent.get('/api/dashboard/landlord');
    expect(res.status).toBe(200);
    expect(res.body.data.month).toBe('2026-03');
    expect(res.body.data.billedPoisha).toBe(4_500_000);
  });

  it.each(['2026-13', '2026-3', 'march', '2026-03-01'])('month=%s is VALIDATION_FAILED', async (m) => {
    const res = await w.landlord.agent.get(`/api/dashboard/landlord?month=${m}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it("another org's data is never counted (org B has 9,000,000 billed, an urgent request)", async () => {
    const res = await w.landlord.agent.get('/api/dashboard/landlord?month=2026-03');
    expect(res.body.data.billedPoisha).toBe(4_500_000);
    expect(res.body.data.outstandingPoisha).toBe(4_300_000);
    expect(res.body.data.openRequests.urgent).toBe(2);
    // and org B's landlord sees only org B: billed 9,000,000, collected 1,000,000, outstanding 8,000,000 (overdue: due 03-01)
    const b = await w.landlordB.agent.get('/api/dashboard/landlord?month=2026-03');
    expect(b.status).toBe(200);
    expect(b.body.data).toMatchObject({
      billedPoisha: 9_000_000,
      collectedPoisha: 1_000_000,
      outstandingPoisha: 8_000_000,
      overdueCount: 1,
      occupancy: { occupiedUnits: 1, totalUnits: 1 },
      openRequests: { urgent: 1, normal: 0, low: 0, total: 1 },
    });
  });

  it("using another org's X-Org-Id is 404 (not a member), never that org's numbers", async () => {
    // control: the same landlord reads their own org fine
    expect((await w.landlord.agent.get('/api/dashboard/landlord?month=2026-03')).status).toBe(200);
    const res = await w.landlord.agent
      .get('/api/dashboard/landlord?month=2026-03')
      .set('X-Org-Id', w.orgB.id);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
  });

  it('roles: caretaker 403, tenant 403, signed out 401', async () => {
    for (const a of [w.ct1, w.t1]) {
      const res = await a.agent.get('/api/dashboard/landlord?month=2026-03');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    const anon = await request(ctx.app)
      .get('/api/dashboard/landlord?month=2026-03')
      .set('X-Org-Id', w.orgA.id);
    expect(anon.status).toBe(401);
    expect(anon.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
  });
});
