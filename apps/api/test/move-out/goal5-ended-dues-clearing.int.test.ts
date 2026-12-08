import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { q } from '../helpers/pg';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { clock } from '../../src/lib/clock';
import { makeWorld, issuedBill, TODAY_ISO, MOVE_OUT, type MoveOutWorld } from './fixture';

/**
 * Goal 5 bug hunt, issue #54: an `ended_with_dues` lease flips to `ended` as soon as its open balance is 0, also
 * when the balance is cleared by an adjustment, a late-fee waiver or a bill void (07-BILLING Rule 7), not only by a payment.
 * Fixture (no deposit): Jan bill 200,000 unpaid + final Feb bill 535,700 (1,500,000 x 10/28 -> whole taka) after the end.
 */
describe('Goal 5 #54: ended_with_dues closes when the dues are cleared without a payment', () => {
  let ctx: TestCtx;
  let w: MoveOutWorld;
  let jan: string;
  let feb: string;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    clock.set(TODAY_ISO);
    w = await makeWorld(ctx, { deposit: false });
    jan = await issuedBill(w, '2027-01-01', 200000);
    const res = await w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
    expect(res.status).toBe(200);
    feb = (
      await q<{ id: string }>(`select id from bills where lease_id=$1 and period_month='2027-02-01'`, [
        w.leaseId,
      ])
    )[0]!.id;
  });
  afterEach(() => clock.reset());

  const leaseStatus = async () =>
    (await q<{ status: string }>(`select status::text as status from leases where id=$1`, [w.leaseId]))[0]!
      .status;
  const adjust = (billId: string, amountPoisha: number) =>
    w.landlord.agent.post(`/api/bills/${billId}/adjustments`).send({ amountPoisha, reason: 'forgiven' });
  const voidBill = (billId: string) =>
    w.landlord.agent.post(`/api/bills/${billId}/void`).send({ reason: 'forgiven' });
  const payFeb = () =>
    w.landlord.agent
      .post('/api/payments')
      .send({ leaseId: w.leaseId, amountPoisha: 535700, method: 'cash', paidOn: '2027-02-05' });

  it('starts as ended_with_dues with 735,700 open', async () => {
    expect(await leaseStatus()).toBe('ended_with_dues');
  });

  it('negative adjustments that bring every bill to 0 flip the lease to ended', async () => {
    expect((await adjust(jan, -200000)).status).toBe(201);
    expect(await leaseStatus()).toBe('ended_with_dues'); // Feb still open
    expect((await adjust(feb, -535700)).status).toBe(201);
    expect(await leaseStatus()).toBe('ended');
  });

  it('a partial adjustment does not close the lease', async () => {
    expect((await adjust(jan, -200000)).status).toBe(201);
    expect((await adjust(feb, -500000)).status).toBe(201);
    expect(await leaseStatus()).toBe('ended_with_dues');
  });

  it('voiding the last open bills flips the lease to ended', async () => {
    expect((await voidBill(jan)).status).toBe(200);
    expect(await leaseStatus()).toBe('ended_with_dues');
    expect((await voidBill(feb)).status).toBe(200);
    expect(await leaseStatus()).toBe('ended');
  });

  it('a payment on one bill plus a void of the other flips the lease to ended', async () => {
    expect((await voidBill(jan)).status).toBe(200);
    expect((await payFeb()).status).toBe(201);
    expect(await leaseStatus()).toBe('ended');
  });

  it('waiving the last late fee flips the lease to ended', async () => {
    // Jan carries a late fee of 80,000 (applied before the move-out in real life; inserted here), total 280,000.
    await q(
      `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha) values ($1,$2,'late_fee','Late fee',80000)`,
      [w.org.id, jan],
    );
    await q(`update bills set total_poisha = total_poisha + 80000, late_fee_applied_at = now() where id=$1`, [
      jan,
    ]);
    expect((await adjust(feb, -535700)).status).toBe(201);
    expect((await adjust(jan, -200000)).status).toBe(201);
    expect(await leaseStatus()).toBe('ended_with_dues'); // only the late fee is left
    const res = await w.landlord.agent
      .post(`/api/bills/${jan}/late-fee/waive`)
      .send({ reason: 'Bank delay' });
    expect(res.status).toBe(200);
    expect(await leaseStatus()).toBe('ended');
  });
});
