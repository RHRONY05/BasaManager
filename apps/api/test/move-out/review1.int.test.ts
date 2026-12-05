import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import pino from 'pino';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeUnit, makeLease } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { createPrisma } from '../../src/config/db';
import { workerUrl } from '../helpers/env';
import { clock } from '../../src/lib/clock';
import { runApplyLateFees } from '../../../../apps/worker/src/jobs/applyLateFees.js';
import { runIssueReminders } from '../../../../apps/worker/src/jobs/issueReminders.js';
import { makeWorld, issuedBill, counts, TODAY_ISO, MOVE_OUT, type MoveOutWorld } from './fixture';

/**
 * V15 review round 1 (brief V15-review1.md), decisions 2, 3, 4, 7.
 * Fixture money (poisha): rent 1,500,000, deposit 2,400,000 held, move-out 10 Feb 2027 (10/28 of the month).
 * Prorated rent  = 1,500,000 x 10/28 = 535,714.29 -> 535,700 (rounded to a whole taka, Rule 2b / Example 7).
 * Prorated 'Service' 100,000 x 10/28 = 35,714.29 -> 35,700.
 *
 * New settlement fields (04-API): depositAppliedPoisha = max(0, min(held, totalDues)),
 * depositRefundedPoisha = held - depositAppliedPoisha. Both in preview and in the end response.
 */
describe('V15 review 1', () => {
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

  const preview = (a = w.landlord, id = w.leaseId, qs = `moveOutDate=${MOVE_OUT}`) =>
    a.agent.get(`/api/leases/${id}/settlement-preview?${qs}`);
  const end = (a = w.landlord, id = w.leaseId, body: Record<string, unknown> = { moveOutDate: MOVE_OUT }) =>
    a.agent.post(`/api/leases/${id}/end`).send(body);
  const leaseStatus = async (id = w.leaseId) =>
    (await q<{ status: string }>(`select status::text as status from leases where id=$1`, [id]))[0]!.status;
  const billRow = async (id: string) =>
    (
      await q<{ status: string; total: string; paid: string }>(
        `select status::text as status, total_poisha::text as total, paid_poisha::text as paid from bills where id=$1`,
        [id],
      )
    )[0]!;
  const unpaidSum = async (leaseId = w.leaseId) =>
    Number(
      (
        await q<{ s: string }>(
          `select coalesce(sum(total_poisha - paid_poisha),0)::text as s from bills
           where lease_id=$1 and status in ('issued','partially_paid')`,
          [leaseId],
        )
      )[0]!.s,
    );
  const credits = (leaseId = w.leaseId) =>
    q<{ kind: string; amount: string; bill_id: string | null; note: string | null }>(
      `select kind::text as kind, amount_poisha::text as amount, bill_id, note from credit_entries
       where lease_id=$1 order by created_at, id`,
      [leaseId],
    );
  const setDeposit = async (poisha: number) => {
    await q(`delete from deposit_entries where lease_id=$1`, [w.leaseId]);
    await q(
      `insert into deposit_entries (org_id, lease_id, kind, amount_poisha, recorded_by) values ($1,$2,'received',$3,$4)`,
      [w.org.id, w.leaseId, poisha, w.org.landlordUserId],
    );
  };
  const detailPaths = (res: { body: { error: { details?: Array<{ path: string }> } } }) =>
    (res.body.error.details ?? []).map((d) => d.path);

  // ── Decision 2: settle the bills at end ─────────────────────────────────────────────────────────
  describe('decision 2: the end settles the bills oldest first', () => {
    it('deposit 10,000 < Jan 15,000 + Feb 5,357: Jan gets the whole deposit, remaining unpaid == amountOwed, ended_with_dues', async () => {
      await setDeposit(1000000);
      const jan = await issuedBill(w, '2027-01-01', 1500000);
      const res = await end();
      expect(res.status).toBe(200);
      const s = res.body.data.settlement;
      // dues 1,500,000 + 535,700 = 2,035,700; deposit 1,000,000 -> owed 1,035,700
      expect(s.amountOwedPoisha).toBe(1035700);
      expect(res.body.data.status).toBe('ended_with_dues');
      expect(await leaseStatus()).toBe('ended_with_dues');

      expect(await billRow(jan)).toEqual({ status: 'partially_paid', total: '1500000', paid: '1000000' });
      const feb = (
        await q<{ id: string }>(`select id from bills where lease_id=$1 and period_month='2027-02-01'`, [
          w.leaseId,
        ])
      )[0]!;
      expect(await billRow(feb.id)).toEqual({ status: 'issued', total: '535700', paid: '0' });
      expect(await unpaidSum()).toBe(s.amountOwedPoisha); // 500,000 + 535,700

      // ledger: the deposit becomes credit, then the credit is applied to the oldest bill
      expect(await credits()).toEqual([
        expect.objectContaining({
          kind: 'overpayment',
          amount: '1000000',
          note: 'deposit applied at move-out',
        }),
        expect.objectContaining({ kind: 'applied', amount: '-1000000', bill_id: jan }),
      ]);
    });

    it('lease credit is applied too, oldest bill first: deposit 5,000 + credit 3,000 = 8,000 into Jan 15,000', async () => {
      await setDeposit(500000);
      await q(
        `insert into credit_entries (org_id, lease_id, amount_poisha, kind) values ($1,$2,300000,'overpayment')`,
        [w.org.id, w.leaseId],
      );
      const jan = await issuedBill(w, '2027-01-01', 1500000);
      const res = await end();
      expect(res.status).toBe(200);
      // settlement = 500,000 - (1,500,000 + 535,700) + 300,000 = -1,235,700
      expect(res.body.data.settlement.amountOwedPoisha).toBe(1235700);
      expect(await billRow(jan)).toEqual({ status: 'partially_paid', total: '1500000', paid: '800000' });
      expect(await unpaidSum()).toBe(1235700); // 700,000 left on Jan + 535,700 final
      expect(await leaseStatus()).toBe('ended_with_dues');
    });

    it('allocates across bills by period: Dec and Jan paid in full, the final Feb bill partly', async () => {
      const dec = await issuedBill(w, '2026-12-01', 1000000);
      const jan = await issuedBill(w, '2027-01-01', 1000000);
      // dues 1,000,000 + 1,000,000 + 535,700 = 2,535,700; deposit 2,400,000 -> owed 135,700
      const res = await end();
      expect(res.status).toBe(200);
      expect(res.body.data.settlement.amountOwedPoisha).toBe(135700);
      expect(await billRow(dec)).toEqual({ status: 'paid', total: '1000000', paid: '1000000' });
      expect(await billRow(jan)).toEqual({ status: 'paid', total: '1000000', paid: '1000000' });
      const feb = (
        await q<{ id: string }>(`select id from bills where lease_id=$1 and period_month='2027-02-01'`, [
          w.leaseId,
        ])
      )[0]!.id;
      expect(await billRow(feb)).toEqual({ status: 'partially_paid', total: '535700', paid: '400000' });
      expect(await unpaidSum()).toBe(135700);
    });

    it('deposit covers everything: every bill paid, nothing owed, lease ended', async () => {
      const jan = await issuedBill(w, '2027-01-01', 200000);
      const res = await end();
      expect(res.body.data.status).toBe('ended');
      expect(await leaseStatus()).toBe('ended');
      expect(await billRow(jan)).toEqual({ status: 'paid', total: '200000', paid: '200000' });
      expect(await unpaidSum()).toBe(0);
    });

    it('a later payment that clears an ended_with_dues lease flips it to ended; a partial one does not', async () => {
      await setDeposit(1000000);
      await issuedBill(w, '2027-01-01', 1500000);
      expect((await end()).status).toBe(200);
      expect(await unpaidSum()).toBe(1035700);

      const pay = (amountPoisha: number) =>
        w.landlord.agent
          .post('/api/payments')
          .send({ leaseId: w.leaseId, amountPoisha, method: 'cash', paidOn: '2027-02-05' });
      expect((await pay(1000000)).status).toBe(201);
      expect(await leaseStatus()).toBe('ended_with_dues'); // 35,700 still open
      expect(await unpaidSum()).toBe(35700);
      expect((await pay(35700)).status).toBe(201);
      expect(await unpaidSum()).toBe(0);
      expect(await leaseStatus()).toBe('ended');
    });

    describe('no automatic charges after move-out', () => {
      const workerCtx = () => {
        const prisma = createPrisma(workerUrl());
        return { prisma, redis: ctx.redis, logger: pino({ level: 'silent' }) };
      };
      /** Two leases in one org, each with an issued Jan bill (due 10 Jan 2027, balance 15,000). */
      async function twoLeases(endedStatus: 'ended' | 'ended_with_dues') {
        await q(
          `update buildings set late_fee_type = 'flat', late_fee_value = 50000, grace_days = 0 where id = $1`,
          [w.buildingId],
        );
        const unit2 = await makeUnit(w.org.id, w.buildingId, { label: 'B2' });
        const live = await makeLease(w.org.id, unit2, w.org.landlordUserId, { status: 'active' });
        const liveBill = await issuedBill({ org: w.org, leaseId: live }, '2027-01-01', 1500000);
        const endedBill = await issuedBill(w, '2027-01-01', 1500000);
        await q(`update leases set status=$2::lease_status where id=$1`, [w.leaseId, endedStatus]);
        return { live, liveBill, endedBill };
      }

      it.each(['ended', 'ended_with_dues'] as const)(
        'applyLateFees skips bills of a %s lease',
        async (status) => {
          const { liveBill, endedBill } = await twoLeases(status);
          const prisma = createPrisma(workerUrl());
          try {
            const res = await runApplyLateFees({
              ...workerCtx(),
              prisma,
              now: () => new Date('2027-03-01T00:00:00+06:00'),
            });
            // the control lease proves the job runs and charges
            expect((await billRow(liveBill)).total).toBe('1550000');
            expect(res.applied).toBe(1);
            expect((await billRow(endedBill)).total).toBe('1500000');
            expect(
              await q(`select 1 from bill_lines where bill_id=$1 and kind='late_fee'`, [endedBill]),
            ).toHaveLength(0);
          } finally {
            await prisma.$disconnect();
          }
        },
      );

      it.each(['ended', 'ended_with_dues'] as const)(
        'issueReminders queues nothing for a %s lease',
        async (status) => {
          const { live } = await twoLeases(status);
          const prisma = createPrisma(workerUrl());
          try {
            // 10 Jan 2027 is the due date of both bills: "due today" reminder
            const res = await runIssueReminders({
              ...workerCtx(),
              prisma,
              now: () => new Date('2027-01-10T09:00:00+06:00'),
            });
            expect(res.queued).toBe(1);
            const rows = await q<{ lease_id: string }>(
              `select payload->>'leaseId' as lease_id from outbox where type='bill.reminder'`,
            );
            expect(rows).toEqual([{ lease_id: live }]);
          } finally {
            await prisma.$disconnect();
          }
        },
      );
    });
  });

  // ── Decision 3: move-out month bill already issued / paid ───────────────────────────────────────
  describe('decision 3: the issued move-out month is adjusted, not skipped', () => {
    const lines = (billId: string) =>
      q<{ kind: string; label: string; amount: string }>(
        `select kind::text as kind, label, amount_poisha::text as amount from bill_lines where bill_id=$1 order by amount_poisha`,
        [billId],
      );

    it('rent and fixed charge get "Move-out proration" adjustment lines (prorated - full), total recomputed', async () => {
      await q(
        `insert into lease_charges (org_id, lease_id, name, amount_poisha) values ($1,$2,'Service',100000)`,
        [w.org.id, w.leaseId],
      );
      const feb = await issuedBill(w, '2027-02-01', 1600000);
      await q(
        `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha) values ($1,$2,'fixed_charge','Service',100000)`,
        [w.org.id, feb],
      );
      // the rent line is 1,600,000 from the fixture helper; make it the true 1,500,000 so the bill is 1,600,000
      await q(`update bill_lines set amount_poisha = 1500000 where bill_id=$1 and kind='rent'`, [feb]);

      const res = await end();
      expect(res.status).toBe(200);
      // rent: 535,700 - 1,500,000 = -964,300; Service: 35,700 - 100,000 = -64,300; total 1,600,000 - 1,028,600
      const adj = (await lines(feb)).filter((l) => l.kind === 'adjustment');
      expect(adj.map((l) => Number(l.amount)).sort((a, b) => a - b)).toEqual([-964300, -64300]);
      for (const l of adj) expect(l.label).toMatch(/^Move-out proration/);
      expect(await billRow(feb)).toEqual(expect.objectContaining({ total: '571400' })); // 535,700 + 35,700
      expect(await q(`select 1 from bills where lease_id=$1`, [w.leaseId])).toHaveLength(1);
      // the original lines are untouched
      expect((await lines(feb)).filter((l) => l.kind !== 'adjustment')).toHaveLength(2);

      const s = res.body.data.settlement;
      expect(s.finalBill.billId).toBe(feb);
      expect(s.finalBill.totalPoisha).toBe(571400);
      expect(s.unpaidBills).toEqual([]); // the adjusted move-out bill is the final bill, not an "other" due
      expect(s.totalDuesPoisha).toBe(571400);
      expect(s.settlementPoisha).toBe(2400000 - 571400); // 1,828,600
      expect(await billRow(feb)).toEqual({ status: 'paid', total: '571400', paid: '571400' }); // deposit applied
    });

    it('preview shows the same adjusted figures and writes nothing', async () => {
      const feb = await issuedBill(w, '2027-02-01', 1500000);
      const before = await counts(w.leaseId);
      const d = (await preview()).body.data;
      expect(d.finalBill.totalPoisha).toBe(535700);
      expect(d.settlementPoisha).toBe(2400000 - 535700);
      expect(await counts(w.leaseId)).toEqual(before);
      expect((await billRow(feb)).total).toBe('1500000');
    });

    it('submeter unit: an electricity line for move-out reading - previous reading is added', async () => {
      const m = await makeWorld(ctx, { meter: true });
      const feb = await issuedBill(m, '2027-02-01', 1500000);
      const res = await end(m.landlord, m.leaseId, { moveOutDate: MOVE_OUT, moveOutReading: 1155 });
      expect(res.status).toBe(200);
      // 1,155 - 1,000 (move-in reading) = 155 units x 900 = 139,500
      const el = (await lines(feb)).find((l) => l.kind === 'electricity')!;
      expect(el.amount).toBe('139500');
      // 1,500,000 - 964,300 + 139,500 = 675,200 (= 535,700 prorated rent + 139,500)
      expect((await billRow(feb)).total).toBe('675200');
      expect(res.body.data.settlement.finalBill.totalPoisha).toBe(675200);
    });

    it('submeter unit: the move-out reading is required (400, preview and end) and nothing changes', async () => {
      const m = await makeWorld(ctx, { meter: true });
      const feb = await issuedBill(m, '2027-02-01', 1500000);
      const before = await counts(m.leaseId);
      for (const res of [
        await preview(m.landlord, m.leaseId),
        await end(m.landlord, m.leaseId, { moveOutDate: MOVE_OUT }),
      ]) {
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
        expect(detailPaths(res)).toContain('moveOutReading');
      }
      expect(await counts(m.leaseId)).toEqual(before);
      expect((await billRow(feb)).total).toBe('1500000');
    });

    it('an issued and PAID bill: the excess over the new total becomes credit and is refunded', async () => {
      const feb = await issuedBill(w, '2027-02-01', 1500000, 1500000);
      const res = await end();
      expect(res.status).toBe(200);
      // new total 535,700 (adjustment -964,300); the tenant paid 1,500,000 -> 964,300 too much
      expect((await billRow(feb)).total).toBe('535700');
      expect((await billRow(feb)).status).toBe('paid');
      expect(await credits()).toContainEqual(
        expect.objectContaining({ kind: 'overpayment', amount: '964300' }),
      );
      const s = res.body.data.settlement;
      // dues 0 (the bill is paid) -> deposit not needed; refund = deposit 2,400,000 + credit 964,300
      expect(s.finalBill.billId).toBe(feb);
      expect(s.totalDuesPoisha).toBe(0);
      expect(s.settlementPoisha).toBe(3364300);
      expect(s.refundPoisha).toBe(3364300);
      expect(s.outcome).toBe('refund');
      expect(await leaseStatus()).toBe('ended');
    });
  });

  // ── Decision 4: bound moveOutDate ───────────────────────────────────────────────────────────────
  describe('decision 4: moveOutDate bounds', () => {
    it('a month after the current Dhaka month (today 5 Feb 2027) is 400 on preview and end, nothing written', async () => {
      const before = await counts(w.leaseId);
      const p = await preview(w.landlord, w.leaseId, 'moveOutDate=2027-03-01');
      const e = await end(w.landlord, w.leaseId, { moveOutDate: '2027-03-01' });
      for (const res of [p, e]) {
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
        expect(detailPaths(res)).toContain('moveOutDate');
      }
      expect(await counts(w.leaseId)).toEqual(before);
      expect(await leaseStatus()).toBe('active');
    });

    it('later days of the current month are still fine', async () => {
      expect((await preview(w.landlord, w.leaseId, 'moveOutDate=2027-02-28')).status).toBe(200);
      expect((await end(w.landlord, w.leaseId, { moveOutDate: '2027-02-28' })).status).toBe(200);
    });

    it('a month earlier than the latest bill of the lease is 400 (Feb bill exists, move-out in January)', async () => {
      await issuedBill(w, '2027-02-01', 1500000);
      const before = await counts(w.leaseId);
      const p = await preview(w.landlord, w.leaseId, 'moveOutDate=2027-01-20');
      const e = await end(w.landlord, w.leaseId, { moveOutDate: '2027-01-20' });
      for (const res of [p, e]) {
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
        expect(detailPaths(res)).toContain('moveOutDate');
      }
      expect(await counts(w.leaseId)).toEqual(before);
    });

    it('the same month as the latest bill is allowed', async () => {
      await issuedBill(w, '2027-01-01', 1500000);
      expect((await end(w.landlord, w.leaseId, { moveOutDate: '2027-01-20' })).status).toBe(200);
    });
  });

  // ── Decision 7 (+ 8 fields): applied deposit is never negative ──────────────────────────────────
  describe('decision 7 / 8: deposit applied and refunded', () => {
    it('a draft discount larger than the prorated final bill: applied 0, refunded == held, never more', async () => {
      const draft = await issuedBill(w, '2027-02-01', 1500000);
      await q(`update bills set status='draft', issued_at=null where id=$1`, [draft]);
      // discount -8,000 vs prorated rent 5,357: the dues side becomes negative
      await q(
        `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha) values ($1,$2,'adjustment','Goodwill',-800000)`,
        [w.org.id, draft],
      );
      await q(`update bills set total_poisha = 700000 where id=$1`, [draft]);

      const p = (await preview()).body.data;
      expect(p.depositAppliedPoisha).toBe(0);
      expect(p.depositRefundedPoisha).toBe(2400000);

      const res = await end();
      expect(res.status).toBe(200);
      expect(res.body.data.settlement.depositAppliedPoisha).toBe(0);
      expect(res.body.data.settlement.depositRefundedPoisha).toBe(2400000);
      const rows = await q<{ kind: string; amount: string }>(
        `select kind::text as kind, amount_poisha::text as amount from deposit_entries where lease_id=$1 and kind<>'received'`,
        [w.leaseId],
      );
      expect(rows).toEqual([{ kind: 'refunded', amount: '2400000' }]);
    });

    it('Example 7: preview and end report applied 7,357 and refunded 16,643', async () => {
      await issuedBill(w, '2027-01-01', 200000);
      const p = (await preview()).body.data;
      expect([p.depositAppliedPoisha, p.depositRefundedPoisha]).toEqual([735700, 1664300]);
      const e = (await end()).body.data.settlement;
      expect([e.depositAppliedPoisha, e.depositRefundedPoisha]).toEqual([735700, 1664300]);
    });

    it('dues larger than the deposit: applied == held, refunded 0', async () => {
      await setDeposit(1000000);
      await issuedBill(w, '2027-01-01', 1500000);
      const p = (await preview()).body.data;
      expect([p.depositAppliedPoisha, p.depositRefundedPoisha]).toEqual([1000000, 0]);
      const e = (await end()).body.data.settlement;
      expect([e.depositAppliedPoisha, e.depositRefundedPoisha]).toEqual([1000000, 0]);
    });
  });
});
