import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease } from '../helpers/factories';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { clock } from '../../src/lib/clock';
import { issuedBill } from './fixture';

/**
 * Goal 5 bug hunt, issue #56: "today" is the Asia/Dhaka calendar date everywhere (07-BILLING: overdue = today > due_date).
 * 2027-02-10T21:00:00Z = 2027-02-11 03:00 in Dhaka; 2027-02-10T18:30:00Z = 2027-02-11 00:30 in Dhaka.
 * issuedBill() sets due_date = period_month + 9 days, so the Jan 2027 bill is due 2027-01-10 and Feb 2027 is due 2027-02-10.
 */
describe('Goal 5 #56: the overdue flag and cancelPendingLease use the Dhaka date', () => {
  let ctx: TestCtx;
  let org: Awaited<ReturnType<typeof makeOrg>>;
  let leaseId: string;
  let landlord: Actor;
  let tenant: Actor;
  let febBill: string;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    const building = await makeBuilding(org.id, { billDay: 1, dueDay: 10 });
    const unit = await makeUnit(org.id, building, { label: 'A1' });
    leaseId = await makeLease(org.id, unit, org.landlordUserId, { startDate: '2026-01-01' });
    landlord = await landlordOf(ctx, org);
    tenant = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
      [org.id, leaseId, tenant.membershipId],
    );
    febBill = await issuedBill({ org, leaseId }, '2027-02-01', 1500000); // due 2027-02-10
  });
  afterEach(() => clock.reset());

  const overdueIn = async (a: Actor) => {
    const res = await a.agent.get('/api/bills');
    expect(res.status).toBe(200);
    return res.body.data.find((b: { id: string }) => b.id === febBill).overdue as boolean;
  };

  it('02:59 Dhaka on the day after the due date (21:00 UTC): bill list is overdue for landlord and tenant', async () => {
    clock.set('2027-02-10T21:00:00.000Z');
    expect(await overdueIn(landlord)).toBe(true);
    expect(await overdueIn(tenant)).toBe(true);
  });

  it('00:30 Dhaka (18:30 UTC the previous day) already counts as the new day: overdue', async () => {
    clock.set('2027-02-10T18:30:00.000Z');
    expect(await overdueIn(landlord)).toBe(true);
  });

  it('GET /bills/:id agrees with the list', async () => {
    clock.set('2027-02-10T21:00:00.000Z');
    const res = await landlord.agent.get(`/api/bills/${febBill}`);
    expect(res.status).toBe(200);
    expect(res.body.data.overdue).toBe(true);
  });

  it('the tenant dashboard and the tenant bill list agree at that hour', async () => {
    clock.set('2027-02-10T21:00:00.000Z');
    const dash = await tenant.agent.get('/api/dashboard/tenant');
    expect(dash.status).toBe(200);
    expect(dash.body.data.dues.overdue).toBe(true);
    expect(await overdueIn(tenant)).toBe(true);
  });

  it('on the due date itself (Dhaka 23:59 = 17:59 UTC) the bill is not overdue yet', async () => {
    clock.set('2027-02-10T17:59:00.000Z');
    expect(await overdueIn(landlord)).toBe(false);
  });

  it('the Dhaka midday of the due date is not overdue; midday next day is', async () => {
    clock.set('2027-02-10T06:00:00.000Z');
    expect(await overdueIn(landlord)).toBe(false);
    clock.set('2027-02-11T06:00:00.000Z');
    expect(await overdueIn(landlord)).toBe(true);
  });

  it('cancelPendingLease stores the Dhaka date as end_date (not the UTC date)', async () => {
    const unit2 = await makeUnit(
      org.id,
      (
        await q<{ building_id: string }>(
          `select building_id from units where id=(select unit_id from leases where id=$1)`,
          [leaseId],
        )
      )[0]!.building_id,
      { label: 'B2' },
    );
    const pending = await makeLease(org.id, unit2, org.landlordUserId, {
      status: 'pending',
      startDate: '2027-06-01',
    });
    clock.set('2027-02-10T21:00:00.000Z'); // 2027-02-11 03:00 in Dhaka
    const res = await landlord.agent.post(`/api/leases/${pending}/cancel`).send({});
    expect(res.status).toBe(200);
    const row = await q<{ status: string; end_date: string }>(
      `select status::text as status, to_char(end_date,'YYYY-MM-DD') as end_date from leases where id=$1`,
      [pending],
    );
    expect(row[0]).toEqual({ status: 'ended', end_date: '2027-02-11' });
  });
});
