import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { clock } from '../../src/lib/clock';
import { makeWorld, issuedBill, counts, TODAY_ISO, MOVE_OUT, type MoveOutWorld } from './fixture';

/**
 * V15 review round 2 (lead decisions): no voids after move-out; an earlier draft blocks the settlement;
 * creditRefundedPoisha and warnings on the settlement.
 */
describe('V15 review 2', () => {
  let ctx: TestCtx;
  let w: MoveOutWorld;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    clock.set(TODAY_ISO);
    w = await makeWorld(ctx);
  });
  afterEach(() => clock.reset());

  const end = () => w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
  const preview = () =>
    w.landlord.agent.get(`/api/leases/${w.leaseId}/settlement-preview?moveOutDate=${MOVE_OUT}`);
  const pay = (amountPoisha: number) =>
    w.landlord.agent
      .post('/api/payments')
      .send({ leaseId: w.leaseId, amountPoisha, method: 'cash', paidOn: '2027-02-05' });
  const voidIt = (id: string) =>
    w.landlord.agent.post(`/api/payments/${id}/void`).send({ reason: 'Entered twice' });
  const paymentStatus = async (id: string) =>
    (await q<{ status: string }>(`select status::text as status from payments where id=$1`, [id]))[0]!.status;

  it.each(['ended', 'ended_with_dues'] as const)(
    'a payment of a %s lease cannot be voided (409), nothing changes',
    async (status) => {
      if (status === 'ended_with_dues') {
        await q(`delete from deposit_entries where lease_id=$1`, [w.leaseId]);
      }
      await issuedBill(w, '2027-01-01', 1500000);
      const paid = await pay(500000);
      expect(paid.status).toBe(201);
      expect((await end()).status).toBe(200);
      expect(
        (
          await q<{ status: string }>(`select status::text as status from leases where id=$1`, [w.leaseId])
        )[0]!.status,
      ).toBe(status);

      const before = await q(
        `select id, paid_poisha::text from bills where lease_id=$1 order by period_month`,
        [w.leaseId],
      );
      const res = await voidIt(paid.body.data.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(res.body.error.message).toMatch(/ended lease can't be voided/);
      expect(await paymentStatus(paid.body.data.id)).toBe('confirmed');
      expect(
        await q(`select id, paid_poisha::text from bills where lease_id=$1 order by period_month`, [
          w.leaseId,
        ]),
      ).toEqual(before);
    },
  );

  it('a payment of a live lease can still be voided', async () => {
    await issuedBill(w, '2027-01-01', 1500000);
    const paid = await pay(500000);
    expect((await voidIt(paid.body.data.id)).status).toBe(200);
  });

  it('a draft of an earlier month blocks preview and end with 409; nothing is written', async () => {
    const jan = await issuedBill(w, '2027-01-01', 1500000);
    await q(`update bills set status='draft', issued_at=null where id=$1`, [jan]);
    const before = await counts(w.leaseId);
    for (const res of [await preview(), await end()]) {
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(res.body.error.message).toBe('Issue or void the draft bills of earlier months first');
    }
    expect(await counts(w.leaseId)).toEqual(before);
  });

  it('settlement reports creditRefundedPoisha (refund - deposit refunded) and an empty warnings list', async () => {
    await q(
      `insert into credit_entries (org_id, lease_id, amount_poisha, kind) values ($1,$2,300000,'overpayment')`,
      [w.org.id, w.leaseId],
    );
    const p = (await preview()).body.data;
    expect(p.warnings).toEqual([]);
    expect(p.depositRefundedPoisha).toBe(2400000 - 535700);
    expect(p.creditRefundedPoisha).toBe(300000);
    const e = (await end()).body.data.settlement;
    expect(e.creditRefundedPoisha).toBe(300000);
  });

  it('a lease charge that is on no line of the issued month is skipped with a warning', async () => {
    await q(`insert into lease_charges (org_id, lease_id, name, amount_poisha) values ($1,$2,'Gas',50000)`, [
      w.org.id,
      w.leaseId,
    ]);
    await issuedBill(w, '2027-02-01', 1500000);
    const p = (await preview()).body.data;
    expect(p.finalBill.totalPoisha).toBe(535700);
    expect(p.warnings).toEqual([expect.stringContaining('"Gas"')]);
  });
});
