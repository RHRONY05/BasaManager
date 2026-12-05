import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { buildWorld, type World } from './world';

/**
 * V14 R3: GET /api/dashboard/caretaker (caretaker only; scoped to assigned buildings)
 *   200 { data: {
 *     readingsMissing: number,      // units of assigned buildings with a lease in active/notice and electricity
 *                                   // mode submeter that have NO meter_readings row for the current Dhaka month
 *     pendingClaims: number,        // payments status pending_claim on leases of units in assigned buildings
 *     myRequests: [{ id, title, status, priority, buildingId }]  // assigned_to = my membership, status
 *                                   // assigned/in_progress/open, in assigned buildings; order unspecified
 *   } }
 * Pinned today = 2026-03-20, current month 2026-03. See world.ts.
 */
describe('V14: GET /api/dashboard/caretaker (R3)', () => {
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

  it('ct1 (Villa B1): 2 readings missing, 2 pending claims, 2 own requests', async () => {
    const res = await w.ct1.agent.get('/api/dashboard/caretaker');
    expect(res.status).toBe(200);
    const d = res.body.data;
    // B1 units with a live lease: U1 U2 U3. Reading exists for U1 (2026-03) => U2 and U3 missing = 2.
    expect(d.readingsMissing).toBe(2);
    // Pending claims on B1 leases: TRX-P1 (L1) + TRX-P2 (L3) = 2 (TRX-P3 is B2, TRX-P4 is confirmed, org B's is foreign)
    expect(d.pendingClaims).toBe(2);
    // Assigned to ct1 and still open: R2 (in_progress) and R3 (assigned). R7 is closed; R6 belongs to ct2.
    expect(d.myRequests.map((r: { id: string }) => r.id).sort()).toEqual(
      [w.requests['r2']!, w.requests['r3']!].sort(),
    );
    const r2 = d.myRequests.find((r: { id: string }) => r.id === w.requests['r2']);
    expect(r2).toMatchObject({
      title: 'R2 urgent in progress',
      status: 'in_progress',
      priority: 'urgent',
      buildingId: w.b1,
    });
  });

  it('ct2 (Tower B2): 1 reading missing, 1 pending claim, 1 own request; never sees B1 numbers', async () => {
    const res = await w.ct2.agent.get('/api/dashboard/caretaker');
    expect(res.status).toBe(200);
    const d = res.body.data;
    // B2 units with a live lease: U4, U6 (U5 ended, U7 archived). Reading exists for U4 => U6 missing = 1.
    expect(d.readingsMissing).toBe(1);
    // Pending claims on B2: TRX-P3 (L4) = 1
    expect(d.pendingClaims).toBe(1);
    expect(d.myRequests.map((r: { id: string }) => r.id)).toEqual([w.requests['r6']]);
  });

  it('a unit that gets its reading drops out of readingsMissing', async () => {
    const { q } = await import('../helpers/pg');
    await q(
      `insert into meter_readings (org_id, unit_id, period_month, reading, entered_by) values ($1,$2,'2026-03-01',50,$3)`,
      [w.orgA.id, w.units.u2, w.orgA.landlordUserId],
    );
    const res = await w.ct1.agent.get('/api/dashboard/caretaker');
    expect(res.body.data.readingsMissing).toBe(1);
  });

  it('roles: landlord 403, tenant 403', async () => {
    for (const a of [w.landlord, w.t1]) {
      const res = await a.agent.get('/api/dashboard/caretaker');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
  });

  it('a caretaker from another org (landlord B acting with org A header) gets 404', async () => {
    expect((await w.ct1.agent.get('/api/dashboard/caretaker')).status).toBe(200); // control
    const res = await w.landlordB.agent.get('/api/dashboard/caretaker').set('X-Org-Id', w.orgA.id);
    expect(res.status).toBe(404);
  });
});
