import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { clock } from '../../src/lib/clock';
import { makeWorld, issuedBill, TODAY_ISO, MOVE_OUT, type MoveOutWorld } from './fixture';

/**
 * Goal 5 bug hunt, issue #53 (brief goal5-bughunt.md).
 *  - POST /leases/:id/end and GET /leases/:id/settlement-preview -> 409 CONFLICT while the lease has a
 *    `pending_claim` payment or an `initiated` SSLCommerz payment intent ("Resolve pending payment claims and online payments first").
 *  - POST /payments/:id/confirm and POST /payments on an `ended` lease -> 409; an IPN on an `ended` lease records
 *    nothing (no payment, no credit, intent not confirmed).
 *  - On `ended_with_dues` a payment is allowed up to the open balance (excess -> 409) and flips the lease to `ended` once cleared.
 * Fixture: rent 1,500,000, deposit 2,400,000 (unless deposit:false), today 5 Feb 2027, move-out 10 Feb 2027.
 */
const VALIDATE_URL = 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php';

describe('Goal 5 #53: payments around move-out', () => {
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

  const end = () => w.landlord.agent.post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
  const preview = () =>
    w.landlord.agent.get(`/api/leases/${w.leaseId}/settlement-preview?moveOutDate=${MOVE_OUT}`);
  const claim = async (amountPoisha = 500000) => {
    const res = await w.tenant.agent
      .post('/api/payments/claims')
      .send({ leaseId: w.leaseId, amountPoisha, method: 'cash', paidOn: '2027-02-04' });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  };
  const record = (amountPoisha: number) =>
    w.landlord.agent
      .post('/api/payments')
      .send({ leaseId: w.leaseId, amountPoisha, method: 'cash', paidOn: '2027-02-05' });
  const leaseStatus = async () =>
    (await q<{ status: string }>(`select status::text as status from leases where id=$1`, [w.leaseId]))[0]!
      .status;
  const count = async (table: string) =>
    Number(
      (await q<{ n: string }>(`select count(*)::text as n from ${table} where lease_id=$1`, [w.leaseId]))[0]!
        .n,
    );
  const insertIntent = async (status = 'initiated', tranId = 'BM-G5-INTENT-0001') => {
    await q(
      `insert into payment_intents (org_id, lease_id, tran_id, amount_poisha, status, session_key, created_by)
       values ($1,$2,$3,500000,$4::payment_intent_status,'SESS',$5)`,
      [w.org.id, w.leaseId, tranId, status, w.tenant.userId],
    );
    return tranId;
  };
  const forceStatus = (s: string) =>
    q(`update leases set status=$2::lease_status where id=$1`, [w.leaseId, s]);

  describe('ending a lease with money in flight', () => {
    beforeEach(async () => {
      w = await makeWorld(ctx);
      await issuedBill(w, '2027-01-01', 200000);
    });

    it('end -> 409 CONFLICT while a payment claim is pending; nothing changes', async () => {
      await claim();
      const before = { bills: await count('bills'), dep: await count('deposit_entries') };
      const res = await end();
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(res.body.error.message).toMatch(/pending payment claims/i);
      expect(await leaseStatus()).toBe('active');
      expect({ bills: await count('bills'), dep: await count('deposit_entries') }).toEqual(before);
    });

    it('settlement-preview -> 409 CONFLICT while a payment claim is pending', async () => {
      await claim();
      const res = await preview();
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
    });

    it('end -> 409 CONFLICT while an SSLCommerz payment intent is initiated (in flight)', async () => {
      await insertIntent('initiated');
      const res = await end();
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(res.body.error.message).toMatch(/online payments/i);
      expect(await leaseStatus()).toBe('active');
    });

    it('settlement-preview -> 409 CONFLICT while an SSLCommerz payment intent is initiated', async () => {
      await insertIntent('initiated');
      expect((await preview()).status).toBe(409);
    });

    it('once the claim is rejected the lease can be ended', async () => {
      const id = await claim();
      const rej = await w.caretaker.agent
        .post(`/api/payments/${id}/reject`)
        .send({ reason: 'No such transfer' });
      expect(rej.status).toBe(200);
      expect((await end()).status).toBe(200);
    });

    it('once the claim is confirmed the lease can be ended', async () => {
      const id = await claim(100000);
      expect((await w.caretaker.agent.post(`/api/payments/${id}/confirm`).send({})).status).toBe(200);
      expect((await end()).status).toBe(200);
    });

    it('failed / cancelled / confirmed intents do not block the end', async () => {
      await insertIntent('failed', 'BM-G5-INTENT-F');
      await insertIntent('cancelled', 'BM-G5-INTENT-C');
      await insertIntent('confirmed', 'BM-G5-INTENT-K');
      expect((await end()).status).toBe(200);
    });
  });

  describe('money arriving on an ended lease', () => {
    beforeEach(async () => {
      w = await makeWorld(ctx);
    });

    it('confirming a pending claim on an ended lease -> 409; claim stays pending, no credit, no receipt', async () => {
      const id = await claim();
      await forceStatus('ended');
      const res = await w.landlord.agent.post(`/api/payments/${id}/confirm`).send({});
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      const p = await q<{ status: string }>(`select status::text as status from payments where id=$1`, [id]);
      expect(p[0]!.status).toBe('pending_claim');
      expect(await count('credit_entries')).toBe(0);
      expect(await q(`select 1 from receipts where payment_id=$1`, [id])).toHaveLength(0);
      expect(await leaseStatus()).toBe('ended');
    });

    it('staff recording a payment on an ended lease -> 409; no payment row, no credit', async () => {
      await forceStatus('ended');
      const res = await record(500000);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(await count('payments')).toBe(0);
      expect(await count('credit_entries')).toBe(0);
    });

    it('a valid IPN for an in-flight intent of an ended lease records no payment and no credit', async () => {
      const tranId = await insertIntent('initiated');
      await forceStatus('ended');
      vi.stubGlobal('fetch', async (input: unknown, init?: unknown) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith(VALIDATE_URL)) {
          const valId = new URL(url).searchParams.get('val_id')!;
          return new Response(
            JSON.stringify({
              status: 'VALID',
              tran_id: tranId,
              val_id: valId,
              amount: '5000.00',
              currency: 'BDT',
              currency_type: 'BDT',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return realFetch(input as Parameters<typeof fetch>[0], init as Parameters<typeof fetch>[1]);
      });
      const res = await request(ctx.app)
        .post('/api/payments/sslcommerz/ipn')
        .type('form')
        .send({
          tran_id: tranId,
          val_id: `val-${tranId}`,
          status: 'VALID',
          amount: '5000.00',
          currency: 'BDT',
        });
      expect(res.status).toBe(200); // the gateway is always answered
      expect(await count('payments')).toBe(0);
      expect(await count('credit_entries')).toBe(0);
      const intent = await q<{ status: string; payment_id: string | null }>(
        `select status::text as status, payment_id from payment_intents where tran_id=$1`,
        [tranId],
      );
      expect(intent[0]!.status).not.toBe('confirmed');
      expect(intent[0]!.payment_id).toBeNull();
      expect(await leaseStatus()).toBe('ended');
    });
  });

  describe('ended_with_dues: payments up to the open balance only', () => {
    // No deposit: Jan 200,000 unpaid + final Feb bill 535,700 (1,500,000 x 10/28 -> whole taka) = 735,700 open.
    beforeEach(async () => {
      w = await makeWorld(ctx, { deposit: false });
      await issuedBill(w, '2027-01-01', 200000);
      const res = await end();
      expect(res.status).toBe(200);
      expect(await leaseStatus()).toBe('ended_with_dues');
    });

    it('a payment above the open balance (735,701) -> 409 and nothing is recorded', async () => {
      const res = await record(735701);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(await count('payments')).toBe(0);
      expect(await count('credit_entries')).toBe(0);
      expect(await leaseStatus()).toBe('ended_with_dues');
    });

    it('a partial payment stays ended_with_dues; paying exactly the rest flips to ended with no credit', async () => {
      expect((await record(100000)).status).toBe(201);
      expect(await leaseStatus()).toBe('ended_with_dues');
      expect((await record(635700)).status).toBe(201);
      expect(await leaseStatus()).toBe('ended');
      expect(await count('credit_entries')).toBe(0);
    });

    it('paying the whole balance in one go flips to ended; any further payment -> 409', async () => {
      expect((await record(735700)).status).toBe(201);
      expect(await leaseStatus()).toBe('ended');
      expect((await record(100)).status).toBe(409);
    });
  });
});
