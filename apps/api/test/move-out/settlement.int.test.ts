import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeUnit, makeLease } from '../helpers/factories';
import { buildTestApp, resetAll, newAgent, loginAs, type TestCtx } from '../helpers/auth';
import { landlordOf, actorIn } from '../helpers/roles';
import { clock } from '../../src/lib/clock';
import {
  makeWorld,
  issuedBill,
  tenantOn,
  counts,
  TODAY_ISO,
  MOVE_OUT,
  MISSING,
  type MoveOutWorld,
} from './fixture';

/**
 * V15 interface (04-API "Leases", defined by the test-designer). Money is integer poisha, dates 'YYYY-MM-DD'.
 *
 *  GET  /api/leases/:id/settlement-preview?moveOutDate=YYYY-MM-DD[&moveOutReading=n]   (landlord only; writes nothing)
 *  POST /api/leases/:id/end  { moveOutDate, moveOutReading? }                          (landlord only)
 *  Both answer 200 with a settlement object (preview: `data` is it; end: `data.settlement` is it):
 *    { moveOutDate,
 *      finalBill: null | { billId: string|null (null in preview), lines: [{kind,label,amountPoisha}], totalPoisha },
 *      unpaidBills: [{ billId, periodMonth, balancePoisha }],   // issued / partially_paid bills with balance > 0,
 *                                                               // NOT the final bill
 *      totalDuesPoisha, depositHeldPoisha, creditPoisha,
 *      settlementPoisha, refundPoisha, amountOwedPoisha, outcome: 'refund'|'tenant_owes'|'even',
 *      leaseStatus: 'ended'|'ended_with_dues' }
 *  End also answers { data: { leaseId, status, endDate, settlement } }.
 *
 *  End, in ONE transaction:
 *   - the month of moveOutDate gets the prorated final bill (Rule 2b) and it is issued. If a draft already exists
 *     for that month it is rewritten (same bill id) with the prorated lines and issued; if an issued bill already
 *     exists for that month nothing new is billed (`finalBill: null`) and its balance counts as unpaid.
 *   - leases: status ended|ended_with_dues, end_date = moveOutDate, move_out_reading, settlement_json = settlement.
 *   - deposit_entries: `applied_to_dues` = min(deposit held, totalDues) and `refunded` = the rest of the deposit
 *     (entries are only written when their amount > 0), so deposit held is 0 afterwards (credit is 0 in these tests).
 *   - memberships of the lease's tenants become `removed` unless they hold another live lease in the org.
 *   - outbox (org_id set, one row each): `lease.ended` payload { leaseId, ... } and `pdf.render`
 *     payload { kind: 'settlement', leaseId } (the worker renders the PDF into a `settlement_pdf` file).
 *   - 409 CONFLICT unless the lease is `active` or `notice`.
 */
describe('V15 T3: settlement preview and end lease (Rule 7)', () => {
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
  const leaseRow = async (id = w.leaseId) =>
    (
      await q<{
        status: string;
        end_date: string | null;
        move_out_reading: number | null;
        settlement_json: { settlementPoisha: number };
      }>(
        `select status, to_char(end_date,'YYYY-MM-DD') as end_date, move_out_reading, settlement_json from leases where id=$1`,
        [id],
      )
    )[0]!;
  const outbox = (type: string, leaseId = w.leaseId) =>
    q<{ org_id: string | null; payload: { kind?: string } }>(
      `select org_id, payload from outbox where type=$1 and payload->>'leaseId'=$2`,
      [type, leaseId],
    );

  describe('GET /leases/:id/settlement-preview', () => {
    it('Example 7: deposit 24,000, unpaid Jan 2,000, final Feb 5,357 -> refund 16,643, and it writes nothing', async () => {
      await issuedBill(w, '2027-01-01', 200000);
      const before = await counts(w.leaseId);
      const res = await preview();
      expect(res.status).toBe(200);
      const d = res.body.data;
      expect(d.moveOutDate).toBe(MOVE_OUT);
      expect(d.finalBill.billId).toBeNull();
      expect(d.finalBill.lines).toEqual([expect.objectContaining({ kind: 'rent', amountPoisha: 535700 })]);
      expect(d.finalBill.totalPoisha).toBe(535700);
      expect(d.unpaidBills).toEqual([expect.objectContaining({ balancePoisha: 200000 })]);
      expect(d).toEqual(
        expect.objectContaining({
          totalDuesPoisha: 735700,
          depositHeldPoisha: 2400000,
          creditPoisha: 0,
          settlementPoisha: 1664300,
          refundPoisha: 1664300,
          amountOwedPoisha: 0,
          outcome: 'refund',
          leaseStatus: 'ended',
        }),
      );
      expect(await counts(w.leaseId)).toEqual(before);
      expect((await leaseRow()).status).toBe('active');
    });

    it('uses the bill balance (total - paid) of partially paid bills; paid and draft bills of other months are not dues', async () => {
      await issuedBill(w, '2026-11-01', 1000000, 1000000); // paid
      await issuedBill(w, '2026-12-01', 1500000, 1000000); // balance 500,000
      await issuedBill(w, '2027-01-01', 200000); // balance 200,000
      const d = (await preview()).body.data;
      expect(
        d.unpaidBills
          .map((b: { balancePoisha: number }) => b.balancePoisha)
          .sort((a: number, b: number) => a - b),
      ).toEqual([200000, 500000]);
      expect(d.totalDuesPoisha).toBe(700000 + 535700);
      expect(d.settlementPoisha).toBe(2400000 - 700000 - 535700);
    });

    it('lease credit is added to the settlement (Rule 7)', async () => {
      await issuedBill(w, '2027-01-01', 200000);
      await q(
        `insert into credit_entries (org_id, lease_id, amount_poisha, kind) values ($1,$2,100000,'overpayment')`,
        [w.org.id, w.leaseId],
      );
      const d = (await preview()).body.data;
      expect(d.creditPoisha).toBe(100000);
      expect(d.settlementPoisha).toBe(2400000 - 735700 + 100000);
    });

    it('dues larger than the deposit: tenant owes, ended_with_dues', async () => {
      await q(`delete from deposit_entries where lease_id=$1`, [w.leaseId]);
      await q(
        `insert into deposit_entries (org_id, lease_id, kind, amount_poisha, recorded_by) values ($1,$2,'received',1000000,$3)`,
        [w.org.id, w.leaseId, w.org.landlordUserId],
      );
      await issuedBill(w, '2027-01-01', 1500000);
      const d = (await preview()).body.data;
      expect(d.settlementPoisha).toBe(1000000 - 1500000 - 535700); // -1,035,700
      expect(d.amountOwedPoisha).toBe(1035700);
      expect(d.refundPoisha).toBe(0);
      expect(d.outcome).toBe('tenant_owes');
      expect(d.leaseStatus).toBe('ended_with_dues');
    });

    it('exactly zero is "even" and the lease would end plainly', async () => {
      await issuedBill(w, '2027-01-01', 2400000 - 535700);
      const d = (await preview()).body.data;
      expect(d.settlementPoisha).toBe(0);
      expect(d.outcome).toBe('even');
      expect(d.leaseStatus).toBe('ended');
    });

    it('works while the lease is on notice; a full-month move-out bills the whole month', async () => {
      await q(`update leases set status='notice' where id=$1`, [w.leaseId]);
      const d = (await preview(w.landlord, w.leaseId, 'moveOutDate=2027-02-28')).body.data;
      expect(d.finalBill.totalPoisha).toBe(1500000);
    });

    it('lease charges are prorated into the final bill, one fixed_charge line each', async () => {
      await q(
        `insert into lease_charges (org_id, lease_id, name, amount_poisha) values ($1,$2,'Service',100000), ($1,$2,'Gas',80000)`,
        [w.org.id, w.leaseId],
      );
      const d = (await preview()).body.data;
      const fixed = d.finalBill.lines.filter((l: { kind: string }) => l.kind === 'fixed_charge');
      expect(
        fixed.map((l: { label: string; amountPoisha: number }) => [l.label, l.amountPoisha]).sort(),
      ).toEqual(
        [
          ['Gas', 28600], // 800 * 10/28 = 285.71 -> 286
          ['Service', 35700], // 1000 * 10/28 = 357.14 -> 357
        ].sort(),
      );
      expect(d.finalBill.totalPoisha).toBe(535700 + 28600 + 35700);
    });

    it('a bill already issued for the move-out month is not billed twice: it is adjusted to the prorated amount (review 1, decision 3)', async () => {
      const feb = await issuedBill(w, '2027-02-01', 1500000);
      const d = (await preview()).body.data;
      // adjustment -964,300 brings 1,500,000 down to the prorated 535,700
      expect(d.finalBill.totalPoisha).toBe(535700);
      expect(d.unpaidBills).toEqual([]);
      expect(d.totalDuesPoisha).toBe(535700);
      expect(d.settlementPoisha).toBe(2400000 - 535700);
      expect(feb).toEqual(expect.any(String));
    });

    describe('electricity (submeter unit)', () => {
      let m: MoveOutWorld;
      beforeEach(async () => {
        m = await makeWorld(ctx, { meter: true });
      });

      it('moveOutReading 1,155 after move-in 1,000 at ৳9.00 -> 155 units = 139,500 added, not prorated', async () => {
        const d = (await preview(m.landlord, m.leaseId, `moveOutDate=${MOVE_OUT}&moveOutReading=1155`)).body
          .data;
        const el = d.finalBill.lines.find((l: { kind: string }) => l.kind === 'electricity');
        expect(el.amountPoisha).toBe(139500);
        expect(d.finalBill.totalPoisha).toBe(535700 + 139500);
        expect(d.settlementPoisha).toBe(2400000 - 535700 - 139500);
      });

      it('400 VALIDATION_FAILED without a reading, or with one lower than the previous reading', async () => {
        for (const qs of [`moveOutDate=${MOVE_OUT}`, `moveOutDate=${MOVE_OUT}&moveOutReading=900`]) {
          const res = await preview(m.landlord, m.leaseId, qs);
          expect(res.status).toBe(400);
          expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
        }
      });
    });

    it.each([
      ['missing', ''],
      ['malformed', 'moveOutDate=tomorrow'],
      ['before the lease started', 'moveOutDate=2025-12-31'],
    ])('400 VALIDATION_FAILED when moveOutDate is %s', async (_n, qs) => {
      const res = await preview(w.landlord, w.leaseId, qs);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('409 CONFLICT for an ended or pending lease', async () => {
      for (const status of ['ended', 'ended_with_dues', 'pending'] as const) {
        const unit = await makeUnit(w.org.id, w.buildingId, { label: `P-${status}` });
        const id = await makeLease(w.org.id, unit, w.org.landlordUserId, { status });
        const res = await preview(w.landlord, id);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
      }
    });

    it('landlord only: caretaker 403, tenant 403, other-org landlord 404, missing 404, anonymous 401', async () => {
      for (const a of [w.caretaker, w.tenant]) {
        const res = await preview(a);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      }
      const landlordB = await landlordOf(ctx, await makeOrg());
      expect((await preview(landlordB)).status).toBe(404);
      expect((await preview(w.landlord, MISSING)).status).toBe(404);
      const anon = await newAgent(ctx).get(
        `/api/leases/${w.leaseId}/settlement-preview?moveOutDate=${MOVE_OUT}`,
      );
      expect(anon.status).toBe(401);
    });
  });

  describe('POST /leases/:id/end', () => {
    it('Example 7 end to end: lease ended, final Feb bill issued, deposit applied and refunded, settlement stored', async () => {
      const jan = await issuedBill(w, '2027-01-01', 200000);
      const res = await end();
      expect(res.status).toBe(200);
      const d = res.body.data;
      expect(d).toEqual(expect.objectContaining({ leaseId: w.leaseId, status: 'ended', endDate: MOVE_OUT }));
      expect(d.settlement).toEqual(
        expect.objectContaining({
          settlementPoisha: 1664300,
          refundPoisha: 1664300,
          outcome: 'refund',
          leaseStatus: 'ended',
          totalDuesPoisha: 735700,
        }),
      );

      const lease = await leaseRow();
      expect(lease.status).toBe('ended');
      expect(lease.end_date).toBe(MOVE_OUT);
      expect(lease.settlement_json.settlementPoisha).toBe(1664300);

      // The web needs the settlement PDF's file id: in the end response, and on every later GET of the lease.
      expect(d.settlementFileId).toEqual(expect.any(String));
      const reread = await w.landlord.agent.get(`/api/leases/${w.leaseId}`);
      expect(reread.body.data.settlementFileId).toBe(d.settlementFileId);

      // the final prorated bill: Feb 2027, one rent line of 5,357; the deposit covers it, so it is paid (review 1, decision 2)
      const bills = await q<{ id: string; status: string; total_poisha: string; issued_at: Date | null }>(
        `select id, status, total_poisha::text, issued_at from bills where lease_id=$1 and period_month='2027-02-01'`,
        [w.leaseId],
      );
      expect(bills).toHaveLength(1);
      expect(bills[0]).toEqual(expect.objectContaining({ status: 'paid', total_poisha: '535700' }));
      expect(bills[0]!.issued_at).not.toBeNull();
      expect(d.settlement.finalBill.billId).toBe(bills[0]!.id);
      const lines = await q<{ kind: string; amount_poisha: string }>(
        `select kind, amount_poisha::text from bill_lines where bill_id=$1`,
        [bills[0]!.id],
      );
      expect(lines).toEqual([{ kind: 'rent', amount_poisha: '535700' }]);
      // January stays what it was
      expect((await q(`select total_poisha::text from bills where id=$1`, [jan]))[0]).toEqual({
        total_poisha: '200000',
      });

      // deposit ledger: 7,357 applied to dues, 16,643 refunded, nothing held
      const entries = await q<{ kind: string; amount_poisha: string }>(
        `select kind, amount_poisha::text from deposit_entries where lease_id=$1 and kind <> 'received'`,
        [w.leaseId],
      );
      expect(entries.map((e) => [e.kind, e.amount_poisha]).sort()).toEqual([
        ['applied_to_dues', '735700'],
        ['refunded', '1664300'],
      ]);
      const lease2 = await w.landlord.agent.get(`/api/leases/${w.leaseId}`);
      expect(lease2.body.data.depositHeldPoisha).toBe(0);
    });

    it('queues exactly one lease.ended and one settlement pdf.render outbox row, written with the end', async () => {
      await end();
      const ended = await outbox('lease.ended');
      expect(ended).toHaveLength(1);
      expect(ended[0]!.org_id).toBe(w.org.id);
      const pdf = await outbox('pdf.render');
      expect(pdf).toHaveLength(1);
      expect(pdf[0]!.org_id).toBe(w.org.id);
      expect(pdf[0]!.payload.kind).toBe('settlement');
    });

    it('dues larger than the deposit: lease ends as ended_with_dues, whole deposit applied, nothing refunded', async () => {
      await q(`delete from deposit_entries where lease_id=$1`, [w.leaseId]);
      await q(
        `insert into deposit_entries (org_id, lease_id, kind, amount_poisha, recorded_by) values ($1,$2,'received',1000000,$3)`,
        [w.org.id, w.leaseId, w.org.landlordUserId],
      );
      await issuedBill(w, '2027-01-01', 1500000);
      const res = await end();
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('ended_with_dues');
      expect(res.body.data.settlement.amountOwedPoisha).toBe(1035700);
      expect((await leaseRow()).status).toBe('ended_with_dues');
      const kinds = await q<{ kind: string; amount_poisha: string }>(
        `select kind, amount_poisha::text from deposit_entries where lease_id=$1 and kind <> 'received'`,
        [w.leaseId],
      );
      expect(kinds).toEqual([{ kind: 'applied_to_dues', amount_poisha: '1000000' }]);
      // still queued: the landlord needs the settlement document either way
      expect(await outbox('pdf.render')).toHaveLength(1);
    });

    it('a lease on notice can be ended; end_date becomes the date given now', async () => {
      await w.tenant.agent.post(`/api/leases/${w.leaseId}/notice`).send({ moveOutDate: '2027-02-20' });
      const res = await end(w.landlord, w.leaseId, { moveOutDate: '2027-02-12' });
      expect(res.status).toBe(200);
      expect((await leaseRow()).end_date).toBe('2027-02-12');
    });

    it('an existing draft for the move-out month is rewritten prorated (same bill id) and issued, not duplicated', async () => {
      const draft = await issuedBill(w, '2027-02-01', 1500000);
      await q(`update bills set status='draft', issued_at=null where id=$1`, [draft]);
      const res = await end();
      expect(res.status).toBe(200);
      const bills = await q<{ id: string; status: string; total_poisha: string }>(
        `select id, status, total_poisha::text from bills where lease_id=$1 and period_month='2027-02-01'`,
        [w.leaseId],
      );
      // issued, then paid from the deposit (review 1, decision 2)
      expect(bills).toEqual([{ id: draft, status: 'paid', total_poisha: '535700' }]);
      expect(res.body.data.settlement.finalBill.billId).toBe(draft);
    });

    it('an already issued bill for the move-out month is adjusted in place and no second bill is created (review 1, decision 3)', async () => {
      const feb = await issuedBill(w, '2027-02-01', 1500000);
      const res = await end();
      expect(res.status).toBe(200);
      expect(res.body.data.settlement.finalBill.billId).toBe(feb);
      expect(res.body.data.settlement.finalBill.totalPoisha).toBe(535700);
      expect(await q(`select 1 from bills where lease_id=$1`, [w.leaseId])).toHaveLength(1);
      expect(res.body.data.settlement.settlementPoisha).toBe(2400000 - 535700);
    });

    it('submeter unit: stores move_out_reading and bills the electricity; 400 and no change without it', async () => {
      const m = await makeWorld(ctx, { meter: true });
      const bad = await end(m.landlord, m.leaseId, { moveOutDate: MOVE_OUT });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((await leaseRow(m.leaseId)).status).toBe('active');
      expect(await q(`select 1 from bills where lease_id=$1`, [m.leaseId])).toHaveLength(0);

      const ok = await end(m.landlord, m.leaseId, { moveOutDate: MOVE_OUT, moveOutReading: 1155 });
      expect(ok.status).toBe(200);
      expect((await leaseRow(m.leaseId)).move_out_reading).toBe(1155);
      expect(ok.body.data.settlement.finalBill.totalPoisha).toBe(535700 + 139500);
    });

    it('tenants lose their membership (removed) so they sign in read-only; a tenant with another live lease keeps it', async () => {
      const unit2 = await makeUnit(w.org.id, w.buildingId, { label: 'A2' });
      const lease2 = await makeLease(w.org.id, unit2, w.org.landlordUserId, { status: 'active' });
      await q(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
        [w.org.id, lease2, w.tenant.membershipId],
      );
      const solo = await tenantOn(w.org.id, w.leaseId, ctx, false); // only on lease 1
      expect((await end()).status).toBe(200);
      const status = async (id: string) =>
        (await q<{ status: string }>(`select status from memberships where id=$1`, [id]))[0]!.status;
      expect(await status(w.tenant.membershipId)).toBe('active'); // still lives in A2
      expect(await status(solo.membershipId)).toBe('removed');
      // the former tenant can still sign in (history stays visible, read-only)
      await loginAs(newAgent(ctx), solo.email, solo.password);
    });

    it('frees the unit: a new lease can start on it afterwards', async () => {
      expect((await end()).status).toBe(200);
      const res = await w.landlord.agent.post('/api/leases').send({
        unitId: w.unitId,
        tenantEmail: `next-${Date.now()}@test.local`,
        tenantName: 'Next Tenant',
        startDate: '2027-03-01',
        monthlyRentPoisha: 1500000,
        depositPoisha: 2400000,
        householdSize: 2,
        charges: [],
      });
      expect(res.status).toBe(201);
    });

    it('409 CONFLICT for an already ended lease and a pending lease; nothing is written', async () => {
      expect((await end()).status).toBe(200);
      const before = await counts(w.leaseId);
      const again = await end();
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(await counts(w.leaseId)).toEqual(before);

      const unit = await makeUnit(w.org.id, w.buildingId, { label: 'PEND' });
      const pending = await makeLease(w.org.id, unit, w.org.landlordUserId, { status: 'pending' });
      const res = await end(w.landlord, pending);
      expect(res.status).toBe(409);
    });

    it('two concurrent ends: one 200, one 409, and everything is written exactly once', async () => {
      await issuedBill(w, '2027-01-01', 200000);
      const [a, b] = await Promise.all([end(), end()]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(
        await q(`select 1 from bills where lease_id=$1 and period_month='2027-02-01'`, [w.leaseId]),
      ).toHaveLength(1);
      expect(await q(`select 1 from deposit_entries where lease_id=$1`, [w.leaseId])).toHaveLength(3); // received, applied, refunded
      expect(await outbox('lease.ended')).toHaveLength(1);
      expect(await outbox('pdf.render')).toHaveLength(1);
      expect((await leaseRow()).status).toBe('ended');
    });

    it('a failure rolls everything back: a bad reading leaves bills, deposit and lease untouched', async () => {
      const m = await makeWorld(ctx, { meter: true });
      const before = await counts(m.leaseId);
      const res = await end(m.landlord, m.leaseId, { moveOutDate: MOVE_OUT, moveOutReading: 10 });
      expect(res.status).toBe(400);
      expect(await counts(m.leaseId)).toEqual(before);
      expect((await leaseRow(m.leaseId)).status).toBe('active');
    });

    it.each([
      ['missing', {}],
      ['malformed', { moveOutDate: 'soon' }],
      ['before the lease started', { moveOutDate: '2025-12-31' }],
      ['reading is not an integer', { moveOutDate: MOVE_OUT, moveOutReading: 1.5 }],
    ])('400 VALIDATION_FAILED when moveOutDate is %s', async (_n, body) => {
      const res = await end(w.landlord, w.leaseId, body as Record<string, unknown>);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect((await leaseRow()).status).toBe('active');
    });

    it('landlord only: caretaker 403, tenant 403, other-org landlord 404, other-org tenant 404, missing 404, anonymous 401', async () => {
      for (const a of [w.caretaker, w.tenant]) {
        const res = await end(a);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      }
      const orgB = await makeOrg();
      expect((await end(await landlordOf(ctx, orgB))).status).toBe(404);
      expect((await end(await actorIn(ctx, orgB.id, 'tenant'))).status).toBe(404);
      expect((await end(w.landlord, MISSING)).status).toBe(404);
      const anon = await newAgent(ctx).post(`/api/leases/${w.leaseId}/end`).send({ moveOutDate: MOVE_OUT });
      expect(anon.status).toBe(401);
      expect((await leaseRow()).status).toBe('active');
      expect(await outbox('lease.ended')).toHaveLength(0);
    });
  });
});
