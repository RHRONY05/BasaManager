import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { clock } from '../src/lib/clock';
import { q } from './helpers/pg';
import { appUrl } from './helpers/env';
import { buildTestApp, loginAs, newAgent, resetAll, type TestCtx } from './helpers/auth';
import { DEMO_ORG_SLUG, runSeed } from '../prisma/seed';

const SEED_TEST_PASSWORD = 'Seed-Demo-Password-123';

describe('V14: demo seed (seed.ts) & dashboard figures', () => {
  let ctx: TestCtx;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(() => resetAll(ctx));

  it('seeds a fresh db idempotently and matches hand-computed dashboards', async () => {
    // Pin day <= 7 in Asia/Dhaka so current-month bills are not past due yet -> overdueCount === 2
    clock.set('2026-03-06T06:00:00.000Z'); // 2026-03-06 12:00 Asia/Dhaka

    await runSeed({
      databaseUrl: appUrl(),
      password: SEED_TEST_PASSWORD,
      appEnv: 'test',
    });

    // Second run must be a no-op (no duplicate org/bills/payments/units)
    await runSeed({
      databaseUrl: appUrl(),
      password: SEED_TEST_PASSWORD,
      appEnv: 'test',
    });

    expect(await q(`select 1 from organizations where slug = $1`, [DEMO_ORG_SLUG])).toHaveLength(1);
    expect(await q(`select 1 from buildings`)).toHaveLength(2);
    expect(await q(`select 1 from units`)).toHaveLength(10);
    expect(await q(`select 1 from unit_charges`)).toHaveLength(34); // 6*4 Villa + 1 G-Shop + 3*3 Tower
    expect(await q(`select 1 from leases where status = 'active'`)).toHaveLength(8);
    expect(await q(`select 1 from lease_charges`)).toHaveLength(27); // 5*4 Villa + 1 G-Shop + 2*3 Tower
    expect(await q(`select 1 from bills`)).toHaveLength(24);
    expect(await q(`select 1 from payments where status = 'confirmed'`)).toHaveLength(18);
    expect(await q(`select 1 from payments where status = 'pending_claim'`)).toHaveLength(1);
    expect(await q(`select 1 from maintenance_requests`)).toHaveLength(5);
    expect(await q(`select 1 from notices`)).toHaveLength(2);

    const orgId = (
      await q<{ id: string }>(`select id from organizations where slug = $1`, [DEMO_ORG_SLUG])
    )[0]!.id;

    // 1. Landlord dashboard checks
    const landlord = await loginAs(newAgent(ctx), 'landlord@demo.test', SEED_TEST_PASSWORD);
    const lRes = await landlord.get('/api/dashboard/landlord').set('X-Org-Id', orgId);
    expect(lRes.status).toBe(200);
    expect(lRes.body.data).toEqual({
      month: '2026-03',
      billedPoisha: 13_986_000,
      collectedPoisha: 2_576_000,
      outstandingPoisha: 13_178_000,
      overdueCount: 2,
      occupancy: { occupiedUnits: 8, totalUnits: 10 },
      openRequests: { urgent: 2, normal: 1, low: 0, total: 3 },
      history: [
        { month: '2025-10', billedPoisha: 0, collectedPoisha: 0 },
        { month: '2025-11', billedPoisha: 0, collectedPoisha: 0 },
        { month: '2025-12', billedPoisha: 0, collectedPoisha: 0 },
        { month: '2026-01', billedPoisha: 13_986_000, collectedPoisha: 13_986_000 },
        { month: '2026-02', billedPoisha: 13_986_000, collectedPoisha: 12_218_000 },
        { month: '2026-03', billedPoisha: 13_986_000, collectedPoisha: 2_576_000 },
      ],
    });

    // 2. Caretaker dashboard checks (assigned to Rahman Villa: 0 readings missing, 1 pending claim, 2 requests)
    const caretaker = await loginAs(newAgent(ctx), 'caretaker@demo.test', SEED_TEST_PASSWORD);
    const cRes = await caretaker.get('/api/dashboard/caretaker').set('X-Org-Id', orgId);
    expect(cRes.status).toBe(200);
    expect(cRes.body.data.readingsMissing).toBe(0);
    expect(cRes.body.data.pendingClaims).toBe(1);
    expect(cRes.body.data.myRequests).toHaveLength(2);

    // 3. Tenant dashboard checks (tenant2 = Villa 1B: m1 arrears 758,000 + m2 unpaid 1,558,000 = 2,316,000, overdue)
    const tenant2 = await loginAs(newAgent(ctx), 'tenant2@demo.test', SEED_TEST_PASSWORD);
    const t2Res = await tenant2.get('/api/dashboard/tenant').set('X-Org-Id', orgId);
    expect(t2Res.status).toBe(200);
    expect(t2Res.body.data.dues).toEqual({
      totalPoisha: 2_316_000,
      billCount: 2,
      nextDueDate: '2026-02-10',
      overdue: true,
    });
    expect(t2Res.body.data.latestNotice).toMatchObject({ title: 'Water tank cleaning this Friday' });
    expect(t2Res.body.data.openRequests).toHaveLength(1);

    // 4. Platform admin login & /me flag
    const admin = await loginAs(newAgent(ctx), 'admin@demo.test', SEED_TEST_PASSWORD);
    const meAdmin = await admin.get('/api/me');
    expect(meAdmin.status).toBe(200);
    expect(meAdmin.body.data.user.isPlatformAdmin).toBe(true);
  });
});
