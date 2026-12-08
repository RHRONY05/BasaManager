import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { q } from '../helpers/pg';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { clock } from '../../src/lib/clock';
import { makeWorld, issuedBill, TODAY_ISO, MOVE_OUT, type MoveOutWorld } from './fixture';

/**
 * Goal 5 #53, lead decision for an SSLCommerz payment that lands after move-out: the intent is `flagged`, no payment or
 * credit is written, and a `payment.flagged` outbox row tells the landlord to refund it in SSLCommerz. On
 * `ended_with_dues` an online payment within the open dues is recorded as usual (and closes the lease).
 */
const VALIDATE_URL = 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php';

describe('Goal 5 #53: SSLCommerz payments after move-out are flagged for a refund', () => {
  let ctx: TestCtx;
  let w: MoveOutWorld;
  const realFetch = globalThis.fetch;

  beforeAll(() => {
    process.env['SSLCOMMERZ_STORE_ID'] = 'teststore001';
    process.env['SSLCOMMERZ_STORE_PASSWORD'] = 'teststore001@ssl';
    process.env['SSLCOMMERZ_SANDBOX'] = 'true';
    process.env['PAYMENTS_MOCK'] = 'false';
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    clock.set(TODAY_ISO);
  });
  afterEach(() => {
    clock.reset();
    vi.unstubAllGlobals();
  });

  const insertIntent = async (amountPoisha: number, tranId: string) => {
    await q(
      `insert into payment_intents (org_id, lease_id, tran_id, amount_poisha, status, session_key, created_by)
       values ($1,$2,$3,$4,'initiated','SESS',$5)`,
      [w.org.id, w.leaseId, tranId, amountPoisha, w.tenant.userId],
    );
  };
  const ipn = async (tranId: string, amountPoisha: number) => {
    const amount = (amountPoisha / 100).toFixed(2);
    vi.stubGlobal('fetch', async (input: unknown, init?: unknown) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(VALIDATE_URL)) {
        const valId = new URL(url).searchParams.get('val_id')!;
        return new Response(
          JSON.stringify({ status: 'VALID', tran_id: tranId, val_id: valId, amount, currency: 'BDT' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return realFetch(input as Parameters<typeof fetch>[0], init as Parameters<typeof fetch>[1]);
    });
    return request(ctx.app)
      .post('/api/payments/sslcommerz/ipn')
      .type('form')
      .send({ tran_id: tranId, val_id: `val-${tranId}`, status: 'VALID', amount, currency: 'BDT' });
  };
  const intentRow = async (tranId: string) =>
    (
      await q<{ status: string; val_id: string | null; payment_id: string | null }>(
        `select status::text as status, val_id, payment_id from payment_intents where tran_id=$1`,
        [tranId],
      )
    )[0]!;
  const flaggedOutbox = () =>
    q<{ payload: { leaseId: string; tranId: string; amountPoisha: number; body: string; link: string } }>(
      `select payload from outbox where type='payment.flagged' and org_id=$1`,
      [w.org.id],
    );
  const leaseStatus = async () =>
    (await q<{ status: string }>(`select status::text as status from leases where id=$1`, [w.leaseId]))[0]!
      .status;

  it('ended lease: intent flagged with its val_id, landlord outbox row written, no payment', async () => {
    w = await makeWorld(ctx);
    await insertIntent(500000, 'BM-G5-FLAG-0001');
    await q(`update leases set status='ended' where id=$1`, [w.leaseId]);

    expect((await ipn('BM-G5-FLAG-0001', 500000)).status).toBe(200);

    expect(await intentRow('BM-G5-FLAG-0001')).toEqual({
      status: 'flagged',
      val_id: 'val-BM-G5-FLAG-0001',
      payment_id: null,
    });
    const rows = await flaggedOutbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({
      leaseId: w.leaseId,
      tranId: 'BM-G5-FLAG-0001',
      amountPoisha: 500000,
      link: `/l/leases/${w.leaseId}`,
    });
    expect(rows[0]!.payload.body).toMatch(/refund it in SSLCommerz/);
    expect(await q(`select 1 from payments where lease_id=$1`, [w.leaseId])).toHaveLength(0);

    // A second IPN for the same flagged intent changes nothing.
    expect((await ipn('BM-G5-FLAG-0001', 500000)).status).toBe(200);
    expect(await flaggedOutbox()).toHaveLength(1);
  });

  describe('ended_with_dues (no deposit: 735,700 open)', () => {
    beforeEach(async () => {
      w = await makeWorld(ctx, { deposit: false });
      await issuedBill(w, '2027-01-01', 200000);
      await insertIntent(735700, 'BM-G5-DUES-EXACT');
      await insertIntent(735800, 'BM-G5-DUES-OVER');
      // The intents were started before the move-out: settle them by hand so the lease can be ended.
      await q(`update payment_intents set status='expired' where lease_id=$1`, [w.leaseId]);
      const res = await w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
      expect(res.status).toBe(200);
      await q(`update payment_intents set status='initiated' where lease_id=$1`, [w.leaseId]);
    });

    it('a payment above the open dues is flagged, nothing recorded', async () => {
      await ipn('BM-G5-DUES-OVER', 735800);
      expect((await intentRow('BM-G5-DUES-OVER')).status).toBe('flagged');
      expect(await flaggedOutbox()).toHaveLength(1);
      expect(await leaseStatus()).toBe('ended_with_dues');
    });

    it('a flagged intent stays final: after a charge raises the dues, a resent IPN still records nothing', async () => {
      await ipn('BM-G5-DUES-OVER', 735800);
      expect((await intentRow('BM-G5-DUES-OVER')).status).toBe('flagged');
      // The landlord adds a charge: the open dues (735,700 + 10,000) now cover the intent's 735,800.
      const [feb] = await q<{ id: string }>(
        `select id from bills where lease_id=$1 and period_month='2027-02-01'`,
        [w.leaseId],
      );
      const adj = await w.landlord.agent
        .post(`/api/bills/${feb!.id}/adjustments`)
        .send({ amountPoisha: 10000, reason: 'Late key return' });
      expect(adj.status).toBe(201);

      expect((await ipn('BM-G5-DUES-OVER', 735800)).status).toBe(200);
      expect(await intentRow('BM-G5-DUES-OVER')).toMatchObject({ status: 'flagged', payment_id: null });
      expect(await q(`select 1 from payments where lease_id=$1`, [w.leaseId])).toHaveLength(0);
      expect(await q(`select 1 from credit_entries where lease_id=$1`, [w.leaseId])).toHaveLength(0);
      expect(await flaggedOutbox()).toHaveLength(1);
      expect(await leaseStatus()).toBe('ended_with_dues');
    });

    it('a payment of exactly the open dues is recorded and closes the lease', async () => {
      await ipn('BM-G5-DUES-EXACT', 735700);
      const row = await intentRow('BM-G5-DUES-EXACT');
      expect(row.status).toBe('confirmed');
      expect(row.payment_id).not.toBeNull();
      expect(await flaggedOutbox()).toHaveLength(0);
      expect(await leaseStatus()).toBe('ended');
    });
  });
});
