import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import pino from 'pino';
import { q } from '../helpers/pg';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { createPrisma } from '../../src/config/db';
import { workerUrl } from '../helpers/env';
import { clock } from '../../src/lib/clock';
import { runApplyLateFees } from '../../../../apps/worker/src/jobs/applyLateFees.js';
import { runIssueReminders } from '../../../../apps/worker/src/jobs/issueReminders.js';
import { makeWorld, issuedBill, TODAY_ISO, type MoveOutWorld } from './fixture';

/**
 * Goal 5 bug hunt, issue #52 (brief goal5-bughunt.md): a lease on `notice` is billed exactly like an `active` one.
 * Fixture: today 2027-02-05, rent 1,500,000 poisha, submeter rate 900, move-in reading 1000, billDay 1, dueDay 10.
 */
describe('Goal 5 #52: leases on notice are billed like active ones', () => {
  let ctx: TestCtx;
  let w: MoveOutWorld;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    clock.set(TODAY_ISO);
  });
  afterEach(() => clock.reset());

  const run = (month = '2027-02') =>
    w.landlord.agent.post('/api/billing/run').send({ buildingId: w.buildingId, month });
  const putReading = (reading: number, month = '2027-02') =>
    w.caretaker.agent.put('/api/readings').send({ unitId: w.unitId, month, reading });
  const bills = (leaseId = w.leaseId) =>
    q<{ id: string; status: string; needs_reading: boolean; total: string }>(
      `select id, status::text as status, needs_reading, total_poisha::text as total from bills
       where lease_id=$1 order by period_month`,
      [leaseId],
    );
  const toNotice = (endDate: string) =>
    q(`update leases set status='notice', end_date=$2, notice_date='2027-01-20' where id=$1`, [
      w.leaseId,
      endDate,
    ]);
  const workerCtx = () => ({
    prisma: createPrisma(workerUrl()),
    redis: ctx.redis,
    logger: pino({ level: 'silent' }),
  });

  describe('bill generation', () => {
    it('POST /billing/run creates the draft for a lease on notice', async () => {
      w = await makeWorld(ctx, { status: 'notice' });
      await toNotice('2027-03-15');
      const res = await run();
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ created: 1, skipped: 0 });
      const rows = await bills();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'draft', total: '1500000' });
    });

    it('in the last month the notice lease is prorated to its end date (20 of 28 days: 1,071,400)', async () => {
      w = await makeWorld(ctx, { status: 'notice' });
      await toNotice('2027-02-20');
      expect((await run()).status).toBe(200);
      const rows = await bills();
      expect(rows).toHaveLength(1);
      // 1,500,000 x 20/28 = 1,071,428.57 -> whole taka 1,071,400
      expect(rows[0]!.total).toBe('1071400');
    });

    it('running twice is still idempotent for a notice lease (one bill)', async () => {
      w = await makeWorld(ctx, { status: 'notice' });
      await toNotice('2027-03-15');
      await run();
      const again = await run();
      expect(again.body.data).toMatchObject({ created: 0 });
      expect(await bills()).toHaveLength(1);
    });
  });

  describe('meter readings for a unit whose lease is on notice', () => {
    async function meterWorldWithDraft() {
      w = await makeWorld(ctx, { meter: true });
      expect((await run()).status).toBe(200); // draft exists while the lease is still active (needs_reading)
      expect((await bills())[0]!.needs_reading).toBe(true);
      const n = await w.tenant.agent
        .post(`/api/leases/${w.leaseId}/notice`)
        .send({ moveOutDate: '2027-03-31' });
      expect(n.status).toBe(200);
    }

    it('PUT /readings uses the lease move-in reading as prev (1100 - 1000 = 100 units, 90,000), not 1,100 units', async () => {
      await meterWorldWithDraft();
      const res = await putReading(1100);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ units: 100, amountPoisha: 90000 });
    });

    it('PUT /readings updates the draft: electricity line added, needs_reading cleared, total 1,590,000', async () => {
      await meterWorldWithDraft();
      expect((await putReading(1100)).status).toBe(200);
      const [b] = await bills();
      expect(b).toMatchObject({ status: 'draft', needs_reading: false, total: '1590000' });
      const lines = await q<{ amount: string }>(
        `select amount_poisha::text as amount from bill_lines where bill_id=$1 and kind='electricity'`,
        [b!.id],
      );
      expect(lines).toEqual([{ amount: '90000' }]);
    });

    it('the draft can then be issued', async () => {
      await meterWorldWithDraft();
      await putReading(1100);
      const [b] = await bills();
      const res = await w.landlord.agent.post(`/api/bills/${b!.id}/issue`);
      expect(res.status).toBe(200);
      expect((await bills())[0]!.status).toBe('issued');
    });

    it('GET /readings shows the draft bill and prev = move-in reading 1000 for the notice unit', async () => {
      await meterWorldWithDraft();
      const res = await w.landlord.agent.get(`/api/readings?buildingId=${w.buildingId}&month=2027-02`);
      expect(res.status).toBe(200);
      const row = res.body.data.find((r: { unitId: string }) => r.unitId === w.unitId);
      const [b] = await bills();
      expect(row).toMatchObject({ prevReading: 1000, needsReading: true, billId: b!.id });
    });
  });

  describe('worker jobs on a notice lease (regression: they must keep charging and reminding)', () => {
    it('applyLateFees charges the overdue bill of a notice lease', async () => {
      w = await makeWorld(ctx, { status: 'notice' });
      await toNotice('2027-03-15');
      await q(
        `update buildings set late_fee_type = 'flat', late_fee_value = 50000, grace_days = 0 where id = $1`,
        [w.buildingId],
      );
      const id = await issuedBill(w, '2027-01-01', 1500000); // due 10 Jan 2027
      const prisma = createPrisma(workerUrl());
      try {
        const res = await runApplyLateFees({
          ...workerCtx(),
          prisma,
          now: () => new Date('2027-03-01T00:00:00+06:00'),
        });
        expect(res.applied).toBe(1);
        const r = await q<{ total: string }>(`select total_poisha::text as total from bills where id=$1`, [
          id,
        ]);
        expect(r[0]!.total).toBe('1550000');
      } finally {
        await prisma.$disconnect();
      }
    });

    it('issueReminders queues the due-today reminder of a notice lease', async () => {
      w = await makeWorld(ctx, { status: 'notice' });
      await toNotice('2027-03-15');
      await issuedBill(w, '2027-01-01', 1500000); // due 10 Jan 2027
      const prisma = createPrisma(workerUrl());
      try {
        const res = await runIssueReminders({
          ...workerCtx(),
          prisma,
          now: () => new Date('2027-01-10T09:00:00+06:00'),
        });
        expect(res.queued).toBe(1);
      } finally {
        await prisma.$disconnect();
      }
    });
  });
});
