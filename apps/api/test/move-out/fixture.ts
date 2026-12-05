import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, makeBill, type Org } from '../helpers/factories';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import type { TestCtx } from '../helpers/auth';

/**
 * Shared V15 move-out fixture. Money (poisha): rent 1,500,000 (৳15,000), deposit 2,400,000 (৳24,000, received),
 * electricity rate 900 (৳9.00) on the building. The unit is `electricity_mode = 'none'` unless `meter` is set.
 * Today in the tests is 5 Feb 2027 (clock.set('2027-02-05T06:00:00.000Z')), move-out 10 Feb 2027 (D = 28).
 * Rule 7 / Example 7: Jan bill ৳2,000 unpaid + final Feb bill ৳5,357 -> refund ৳16,643 (1,664,300 poisha).
 */
export const TODAY_ISO = '2027-02-05T06:00:00.000Z';
export const MOVE_OUT = '2027-02-10';
export const MISSING = '00000000-0000-4000-8000-000000000000';

export interface MoveOutWorld {
  org: Org;
  buildingId: string;
  unitId: string;
  leaseId: string;
  landlord: Actor;
  caretaker: Actor;
  tenant: Actor;
}

export async function makeWorld(
  ctx: TestCtx,
  o: { meter?: boolean; deposit?: boolean; status?: 'active' | 'notice' } = {},
): Promise<MoveOutWorld> {
  const org = await makeOrg();
  const buildingId = await makeBuilding(org.id, { billDay: 1, dueDay: 10 });
  await q(`update buildings set electricity_rate_poisha = 900 where id = $1`, [buildingId]);
  const unitId = await makeUnit(org.id, buildingId, { label: 'A1' });
  await q(`update units set electricity_mode = $2 where id = $1`, [unitId, o.meter ? 'submeter' : 'none']);
  const leaseId = await makeLease(org.id, unitId, org.landlordUserId, {
    status: o.status ?? 'active',
    startDate: '2026-01-01',
  });
  await q(
    `update leases set monthly_rent_poisha = 1500000, deposit_poisha = 2400000, move_in_reading = $2 where id = $1`,
    [leaseId, o.meter ? 1000 : null],
  );
  if (o.deposit !== false) {
    await q(
      `insert into deposit_entries (org_id, lease_id, kind, amount_poisha, recorded_by) values ($1,$2,'received',2400000,$3)`,
      [org.id, leaseId, org.landlordUserId],
    );
  }
  const landlord = await landlordOf(ctx, org);
  const caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [buildingId] });
  const tenant = await tenantOn(org.id, leaseId, ctx);
  return { org, buildingId, unitId, leaseId, landlord, caretaker, tenant };
}

export async function tenantOn(
  orgId: string,
  leaseId: string,
  ctx: TestCtx,
  isPrimary = true,
): Promise<Actor> {
  const t = await actorIn(ctx, orgId, 'tenant');
  await q(`insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,$4)`, [
    orgId,
    leaseId,
    t.membershipId,
    isPrimary,
  ]);
  return t;
}

/** An issued bill with explicit total/paid for `periodMonth` ('YYYY-MM-01'). */
export async function issuedBill(
  w: { org: Org; leaseId: string },
  periodMonth: string,
  totalPoisha: number,
  paidPoisha = 0,
): Promise<string> {
  const id = await makeBill(w.org.id, w.leaseId, { periodMonth, totalPoisha, paidPoisha });
  await q(`update bills set status = $2, issued_at = now(), due_date = ($3::date + 9) where id = $1`, [
    id,
    paidPoisha > 0 ? (paidPoisha >= totalPoisha ? 'paid' : 'partially_paid') : 'issued',
    periodMonth,
  ]);
  await q(
    `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha) values ($1,$2,'rent','Rent',$3)`,
    [w.org.id, id, totalPoisha],
  );
  return id;
}

export const counts = async (leaseId: string) => ({
  bills: (await q(`select 1 from bills where lease_id=$1`, [leaseId])).length,
  lines: (
    await q(`select 1 from bill_lines where bill_id in (select id from bills where lease_id=$1)`, [leaseId])
  ).length,
  deposit: (await q(`select 1 from deposit_entries where lease_id=$1`, [leaseId])).length,
  outbox: (await q(`select 1 from outbox where payload->>'leaseId' = $1`, [leaseId])).length,
});
