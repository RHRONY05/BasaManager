import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import type { TestCtx } from '../helpers/auth';
import { clock } from '../../src/lib/clock';

/**
 * The V14 dashboard fixture ("the world"). Every dashboard test reads figures that are computed BY HAND in
 * the comments of the test files from the rows created here. Money is integer poisha (৳1 = 100 poisha).
 *
 * "Today" is pinned with clock.set to 2026-03-20 12:00 Asia/Dhaka (06:00 UTC); the reporting month is 2026-03.
 *
 * Org A (the org under test)
 *   Buildings: B1 "Villa", B2 "Tower"
 *   Units:     B1: U1 U2 U3 · B2: U4 U5 U6 and U7 (archived, never counted)
 *   Leases:    L1(U1 active) L2(U2 active) L3(U3 notice) L4(U4 active) L5(U5 ended) L6(U6 active); U7 has none
 *   People:    landlord · ct1 (assigned B1) · ct2 (assigned B2) · t1 (on L1) · t2 (on L4)
 * Org B (noise that must never be counted): one building/unit/lease with big bills, a request, a claim, a notice.
 */
export const TODAY_ISO = '2026-03-20T06:00:00.000Z';

export interface World {
  orgA: Org;
  orgB: Org;
  b1: string;
  b2: string;
  units: Record<'u1' | 'u2' | 'u3' | 'u4' | 'u5' | 'u6' | 'u7', string>;
  leases: Record<'l1' | 'l2' | 'l3' | 'l4' | 'l5' | 'l6', string>;
  landlord: Actor;
  ct1: Actor;
  ct2: Actor;
  t1: Actor;
  t2: Actor;
  landlordB: Actor;
  requests: Record<string, string>;
  notices: Record<string, string>;
}

async function bill(
  orgId: string,
  leaseId: string,
  period: string,
  status: 'draft' | 'issued' | 'partially_paid' | 'paid' | 'void',
  total: number,
  paid: number,
  due: string,
): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [orgId, leaseId, period, due, status, total, paid],
  );
  return r[0]!.id;
}

async function request(
  orgId: string,
  buildingId: string,
  unitId: string,
  leaseId: string,
  createdBy: string,
  priority: 'low' | 'normal' | 'urgent',
  status: 'open' | 'assigned' | 'in_progress' | 'resolved' | 'closed',
  title: string,
  assignedTo: string | null = null,
): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to)
     values ($1,$2,$3,$4,$5,'plumbing',$6,$7,'desc',$8,$9) returning id`,
    [orgId, buildingId, unitId, leaseId, createdBy, priority, title, status, assignedTo],
  );
  return r[0]!.id;
}

async function claim(
  orgId: string,
  leaseId: string,
  by: string,
  status: 'pending_claim' | 'confirmed',
  ref: string,
): Promise<void> {
  await q(
    `insert into payments (org_id, lease_id, amount_poisha, method, status, reference, paid_on, submitted_by)
     values ($1,$2,100000,'bkash',$3,$4,'2026-03-05',$5)`,
    [orgId, leaseId, status, ref, by],
  );
}

async function notice(
  orgId: string,
  buildingId: string,
  by: string,
  title: string,
  createdAt: string,
  o: { deletedAt?: string; expiresAt?: string } = {},
): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into notices (org_id, building_id, title, body, created_by, created_at, deleted_at, expires_at)
     values ($1,$2,$3,'body text',$4,$5,$6,$7) returning id`,
    [orgId, buildingId, title, by, createdAt, o.deletedAt ?? null, o.expiresAt ?? null],
  );
  return r[0]!.id;
}

export async function buildWorld(ctx: TestCtx): Promise<World> {
  const orgA = await makeOrg({ name: 'Org A' });
  const by = orgA.landlordUserId;
  const b1 = await makeBuilding(orgA.id, { name: 'Villa' });
  const b2 = await makeBuilding(orgA.id, { name: 'Tower' });
  const u = {
    u1: await makeUnit(orgA.id, b1, { label: 'U1' }),
    u2: await makeUnit(orgA.id, b1, { label: 'U2' }),
    u3: await makeUnit(orgA.id, b1, { label: 'U3' }),
    u4: await makeUnit(orgA.id, b2, { label: 'U4' }),
    u5: await makeUnit(orgA.id, b2, { label: 'U5' }),
    u6: await makeUnit(orgA.id, b2, { label: 'U6' }),
    u7: await makeUnit(orgA.id, b2, { label: 'U7' }),
  };
  await q(`update units set archived_at = now() where id = $1`, [u.u7]);
  const l = {
    l1: await makeLease(orgA.id, u.u1, by, { status: 'active' }),
    l2: await makeLease(orgA.id, u.u2, by, { status: 'active' }),
    l3: await makeLease(orgA.id, u.u3, by, { status: 'notice' }),
    l4: await makeLease(orgA.id, u.u4, by, { status: 'active' }),
    l5: await makeLease(orgA.id, u.u5, by, { status: 'ended' }),
    l6: await makeLease(orgA.id, u.u6, by, { status: 'active' }),
  };
  await q(`update leases set end_date = '2026-02-28' where id = $1`, [l.l5]);

  const landlord = await landlordOf(ctx, orgA);
  const ct1 = await actorIn(ctx, orgA.id, 'caretaker', { buildingIds: [b1] });
  const ct2 = await actorIn(ctx, orgA.id, 'caretaker', { buildingIds: [b2] });
  const t1 = await actorIn(ctx, orgA.id, 'tenant');
  const t2 = await actorIn(ctx, orgA.id, 'tenant');
  for (const [lease, t] of [
    [l.l1, t1],
    [l.l4, t2],
  ] as const) {
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
      [orgA.id, lease, t.membershipId],
    );
  }

  // Bills (period, status, total, paid, due)
  await bill(orgA.id, l.l1, '2025-09-01', 'paid', 900_000, 900_000, '2025-09-10'); // outside the 6-month window
  await bill(orgA.id, l.l2, '2026-01-01', 'paid', 1_200_000, 1_200_000, '2026-01-10');
  await bill(orgA.id, l.l1, '2026-02-01', 'partially_paid', 1_500_000, 400_000, '2026-02-10');
  await bill(orgA.id, l.l2, '2026-02-01', 'paid', 1_200_000, 1_200_000, '2026-02-10');
  await bill(orgA.id, l.l1, '2026-03-01', 'issued', 1_500_000, 0, '2026-03-10');
  await bill(orgA.id, l.l2, '2026-03-01', 'partially_paid', 1_200_000, 500_000, '2026-03-10');
  await bill(orgA.id, l.l3, '2026-03-01', 'paid', 800_000, 800_000, '2026-03-10');
  await bill(orgA.id, l.l4, '2026-03-01', 'issued', 1_000_000, 0, '2026-03-25');
  await bill(orgA.id, l.l5, '2026-03-01', 'void', 999_999, 0, '2026-03-10'); // void: never counted
  await bill(orgA.id, l.l6, '2026-03-01', 'draft', 700_000, 0, '2026-03-10'); // draft: never counted
  await bill(orgA.id, l.l1, '2026-04-01', 'draft', 1_500_000, 0, '2026-04-10'); // draft, another month

  // Maintenance requests (assigned_to = memberships.id)
  const r: Record<string, string> = {};
  r['r1'] = await request(orgA.id, b1, u.u1, l.l1, by, 'urgent', 'open', 'R1 open urgent');
  r['r2'] = await request(
    orgA.id,
    b1,
    u.u2,
    l.l2,
    by,
    'urgent',
    'in_progress',
    'R2 urgent in progress',
    ct1.membershipId,
  );
  r['r3'] = await request(
    orgA.id,
    b1,
    u.u3,
    l.l3,
    by,
    'normal',
    'assigned',
    'R3 normal assigned',
    ct1.membershipId,
  );
  r['r4'] = await request(orgA.id, b2, u.u4, l.l4, by, 'normal', 'resolved', 'R4 resolved');
  r['r5'] = await request(orgA.id, b2, u.u4, l.l4, by, 'low', 'closed', 'R5 closed');
  r['r6'] = await request(
    orgA.id,
    b2,
    u.u6,
    l.l6,
    by,
    'low',
    'assigned',
    'R6 low assigned',
    ct2.membershipId,
  );
  r['r7'] = await request(
    orgA.id,
    b1,
    u.u1,
    l.l1,
    by,
    'normal',
    'closed',
    'R7 closed mine',
    ct1.membershipId,
  );
  r['r10'] = await request(orgA.id, b1, u.u1, l.l1, by, 'normal', 'in_progress', 'R10 normal in progress');

  // Payment claims
  await claim(orgA.id, l.l1, by, 'pending_claim', 'TRX-P1');
  await claim(orgA.id, l.l3, by, 'pending_claim', 'TRX-P2');
  await claim(orgA.id, l.l4, by, 'pending_claim', 'TRX-P3');
  await claim(orgA.id, l.l1, by, 'confirmed', 'TRX-P4');

  // Meter readings for the current month (2026-03-01): U1 (B1) and U4 (B2) are read
  for (const unit of [u.u1, u.u4]) {
    await q(
      `insert into meter_readings (org_id, unit_id, period_month, reading, entered_by) values ($1,$2,'2026-03-01',100,$3)`,
      [orgA.id, unit, by],
    );
  }

  // Notices
  const n: Record<string, string> = {};
  n['n1'] = await notice(orgA.id, b1, by, 'Water tank cleaning', '2026-03-01T06:00:00Z');
  n['n2'] = await notice(orgA.id, b1, by, 'Gate repainting', '2026-03-15T06:00:00Z');
  n['n3'] = await notice(orgA.id, b1, by, 'Deleted notice', '2026-03-18T06:00:00Z', {
    deletedAt: '2026-03-18T07:00:00Z',
  });
  n['n4'] = await notice(orgA.id, b1, by, 'Expired notice', '2026-03-17T06:00:00Z', {
    expiresAt: '2026-03-19T00:00:00Z',
  });
  n['n5'] = await notice(orgA.id, b2, by, 'Lift service', '2026-03-19T06:00:00Z');

  // Org B noise
  const orgB = await makeOrg({ name: 'Org B' });
  const bb = await makeBuilding(orgB.id, { name: 'Noise' });
  const ub = await makeUnit(orgB.id, bb);
  const lb = await makeLease(orgB.id, ub, orgB.landlordUserId, { status: 'active' });
  await bill(orgB.id, lb, '2026-03-01', 'partially_paid', 9_000_000, 1_000_000, '2026-03-01');
  await request(orgB.id, bb, ub, lb, orgB.landlordUserId, 'urgent', 'open', 'B noise');
  await claim(orgB.id, lb, orgB.landlordUserId, 'pending_claim', 'TRX-B1');
  await notice(orgB.id, bb, orgB.landlordUserId, 'B notice', '2026-03-19T09:00:00Z');
  const landlordB = await landlordOf(ctx, orgB);

  clock.set(new Date(TODAY_ISO)); // after sign-ins, so token issuing uses real time
  return {
    orgA,
    orgB,
    b1,
    b2,
    units: u,
    leases: l,
    landlord,
    ct1,
    ct2,
    t1,
    t2,
    landlordB,
    requests: r,
    notices: n,
  };
}
