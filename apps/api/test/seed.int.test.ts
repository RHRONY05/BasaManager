import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { clock } from '../src/lib/clock';
import { q } from './helpers/pg';
import { appUrl } from './helpers/env';
import { buildTestApp, loginAs, newAgent, resetAll, type TestCtx } from './helpers/auth';
import { createPrisma } from '../src/config/db';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { DEMO_ORG_SLUG, runSeed } from '../prisma/seed';

const SEED_TEST_PASSWORD = 'Seed-Demo-Password-123';

const COUNTED_TABLES = [
  'organizations',
  'memberships',
  'buildings',
  'units',
  'unit_charges',
  'leases',
  'lease_charges',
  'lease_tenants',
  'meter_readings',
  'bills',
  'bill_lines',
  'payments',
  'payment_allocations',
  'receipts',
  'maintenance_requests',
  'notices',
] as const;

async function countRows(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of COUNTED_TABLES) {
    out[t] = Number((await q<{ n: string }>(`select count(*)::int as n from ${t}`))[0]!.n);
  }
  return out;
}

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

  it('completes a partly seeded org without deleting or duplicating anything; a second run creates nothing', async () => {
    clock.set('2026-03-06T06:00:00.000Z');
    const opts = { databaseUrl: appUrl(), password: SEED_TEST_PASSWORD, appEnv: 'test' as const };

    // Reference: what a complete seed produces.
    await runSeed(opts);
    const complete = await countRows();
    await resetAll(ctx);
    clock.set('2026-03-06T06:00:00.000Z');

    // A failed earlier run: org, buildings, units, leases, and only January's bills (still unpaid), nothing else.
    await runSeed(opts);
    for (const t of ['maintenance_requests', 'notices', 'meter_readings']) {
      await q(`truncate ${t} cascade`);
      expect((await countRows())['bills'], `truncate ${t} must not touch bills`).toBe(24);
    }
    await q(`truncate payments cascade`);
    expect((await countRows())['bills']).toBe(24);
    await q(
      `delete from bill_lines where bill_id in (select id from bills where period_month <> '2026-01-01')`,
    );
    await q(`delete from bills where period_month <> '2026-01-01'`);
    await q(`update bills set status = 'issued', paid_poisha = 0`);
    const partial = await countRows();
    expect(partial['bills']).toBe(8);
    expect(partial['payments']).toBe(0);
    expect(partial['maintenance_requests']).toBe(0);
    const orgBefore = (await q<{ id: string }>(`select id from organizations`))[0]!.id;
    const leasesBefore = (await q<{ id: string }>(`select id from leases order by id`)).map((r) => r.id);

    await runSeed(opts);

    // Same shape as a complete seed; existing rows are the very same rows.
    const filled = await countRows();
    expect(filled).toEqual(complete);
    expect((await q<{ id: string }>(`select id from organizations`))[0]!.id).toBe(orgBefore);
    expect((await q<{ id: string }>(`select id from leases order by id`)).map((r) => r.id)).toEqual(
      leasesBefore,
    );

    // Dashboards are consistent with the hand-computed figures.
    const landlord = await loginAs(newAgent(ctx), 'landlord@demo.test', SEED_TEST_PASSWORD);
    const res = await landlord.get('/api/dashboard/landlord').set('X-Org-Id', orgBefore);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      month: '2026-03',
      billedPoisha: 13_986_000,
      collectedPoisha: 2_576_000,
      outstandingPoisha: 13_178_000,
      overdueCount: 2,
      occupancy: { occupiedUnits: 8, totalUnits: 10 },
      openRequests: { urgent: 2, normal: 1, low: 0, total: 3 },
    });

    // A further run changes nothing.
    await runSeed(opts);
    expect(await countRows()).toEqual(filled);
  });

  // Payments are decided by bill state, not by reference: a payment that already covers a bill (one the old seed made
  // without a reference, or a real one with another reference) must not be paid a second time.
  it.each([
    [
      'an unreferenced cash payment like the old seed made',
      { leaseUnit: '1B', amount: 1_558_000, method: 'cash' as const, reference: undefined },
    ],
    [
      'a confirmed payment that is not from the seed',
      { leaseUnit: '1A', amount: 1_576_000, method: 'bkash' as const, reference: 'REAL-BKASH-0001' },
    ],
  ])('does not pay a bill twice when it already has %s', async (_name, pre) => {
    clock.set('2026-03-06T06:00:00.000Z');
    const opts = { databaseUrl: appUrl(), password: SEED_TEST_PASSWORD, appEnv: 'test' as const };
    const totals = async () => ({
      payments: Number((await q<{ n: string }>(`select count(*)::int as n from payments`))[0]!.n),
      credits: Number((await q<{ n: string }>(`select count(*)::int as n from credit_entries`))[0]!.n),
      paid: String(
        (await q<{ s: string }>(`select coalesce(sum(paid_poisha), 0)::text as s from bills`))[0]!.s,
      ),
    });

    await runSeed(opts);
    const complete = await totals();
    await resetAll(ctx);
    clock.set('2026-03-06T06:00:00.000Z');

    // Failed earlier run: everything up to January's issued, unpaid bills, then one payment made some other way.
    await runSeed(opts);
    for (const t of ['maintenance_requests', 'notices', 'meter_readings', 'payments']) {
      await q(`truncate ${t} cascade`);
    }
    await q(
      `delete from bill_lines where bill_id in (select id from bills where period_month <> '2026-01-01')`,
    );
    await q(`delete from bills where period_month <> '2026-01-01'`);
    await q(`update bills set status = 'issued', paid_poisha = 0`);

    const lease = (
      await q<{ id: string; org_id: string }>(
        `select l.id, l.org_id from leases l join units u on u.id = l.unit_id
          join buildings b on b.id = u.building_id
         where b.name = 'Rahman Villa' and u.label = $1`,
        [pre.leaseUnit],
      )
    )[0]!;
    const landlord = (
      await q<{ user_id: string; id: string }>(
        `select m.user_id, m.id from memberships m where m.org_id = $1 and m.role = 'landlord'`,
        [lease.org_id],
      )
    )[0]!;
    const db = createPrisma(appUrl());
    try {
      await new PaymentsService(db).recordPayment(
        { orgId: lease.org_id, userId: landlord.user_id, role: 'landlord', membershipId: landlord.id },
        {
          leaseId: lease.id,
          amountPoisha: pre.amount,
          method: pre.method,
          reference: pre.reference,
          paidOn: '2026-01-08',
        },
      );
    } finally {
      await db.$disconnect();
    }

    await runSeed(opts);
    expect(await totals()).toEqual(complete);
    await runSeed(opts);
    expect(await totals()).toEqual(complete);
  });
});
