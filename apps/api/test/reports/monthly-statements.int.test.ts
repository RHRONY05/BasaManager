import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pino from 'pino';
import { createPrisma, type Db } from '../../src/config/db';
import { workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
// Missing until V14. Interface (defined here, reported to the lead):
//   runMonthlyStatements(ctx: JobContext): Promise<{ statementsQueued: number }>
//   monthlyStatementsJob: Job = { name: 'monthlyStatements', schedule: '0 6 1 * *' (Asia/Dhaka), ttlMs: 120_000, run }
//   registered in the `jobs` array of jobs/index.ts.
// For "last month" relative to ctx.now() in Asia/Dhaka, for every non-archived building of every ACTIVE org
// (suspended orgs skipped) it queues, in one transaction per building:
//   - a files row kind 'statement_pdf' (org_id, uploaded_by null) and an outbox 'pdf.render' row
//       payload { fileId, kind: 'statement_pdf', buildingId, month: 'YYYY-MM' }
//   - an outbox 'statement.monthly' row (org_id) payload { month, buildingId, buildingName }  (emailed to the landlord by deliverOutbox)
// Idempotent: a second run for the same month queues nothing (dedupe key per building+month, e.g. payload.dedupeKey
// 'statement:<buildingId>:<month>' with ON CONFLICT DO NOTHING). Writes a job_runs row (job 'monthlyStatements', status ok,
// details.statementsQueued).
import { runMonthlyStatements, monthlyStatementsJob } from '../../../worker/src/jobs/monthlyStatements.js';
import { jobs } from '../../../worker/src/jobs/index.js';

describe('V14: monthlyStatements job (R2)', () => {
  let ctx: TestCtx;
  let prisma: Db;

  beforeAll(() => {
    ctx = buildTestApp();
    prisma = createPrisma(workerUrl());
  });
  afterAll(async () => {
    await prisma.$disconnect();
    await ctx.close();
  });
  beforeEach(() => resetAll(ctx));

  const jobCtx = (now: string) => ({
    prisma,
    redis: {} as never,
    logger: pino({ level: 'silent' }),
    now: () => new Date(now),
  });
  const FIRST_OF_MARCH = '2026-02-28T20:30:00.000Z'; // 2026-03-01 02:30 Asia/Dhaka (UTC+6)

  it('has the documented name, schedule and lock ttl and is registered', () => {
    expect(monthlyStatementsJob.name).toBe('monthlyStatements');
    expect(monthlyStatementsJob.schedule).toBe('0 6 1 * *');
    expect(monthlyStatementsJob.ttlMs).toBe(120_000);
    expect(jobs.map((j) => j.name)).toContain('monthlyStatements');
  });

  it('queues one statement per active, non-archived building for LAST month (Dhaka time)', async () => {
    const x = await makeOrg({ name: 'X' });
    const y = await makeOrg({ name: 'Y' });
    const s = await makeOrg({ name: 'S' });
    const x1 = await makeBuilding(x.id, { name: 'X1' });
    const x2 = await makeBuilding(x.id, { name: 'X2 archived' });
    const y1 = await makeBuilding(y.id, { name: 'Y1' });
    await makeBuilding(s.id, { name: 'S1 suspended org' });
    await q(`update buildings set archived_at = now() where id = $1`, [x2]);
    await q(`update organizations set status = 'suspended' where id = $1`, [s.id]);

    const res = await runMonthlyStatements(jobCtx(FIRST_OF_MARCH));
    // X1 and Y1 only (X2 archived, S suspended)
    expect(res.statementsQueued).toBe(2);

    const render = await q<{
      org_id: string;
      payload: { buildingId: string; month: string; kind: string; fileId: string };
    }>(`select org_id, payload from outbox where type = 'pdf.render' order by payload->>'buildingId'`);
    expect(render.map((r) => r.payload.buildingId).sort()).toEqual([x1, y1].sort());
    for (const r of render) {
      expect(r.payload.month).toBe('2026-02'); // last month, not March
      expect(r.payload.kind).toBe('statement_pdf');
    }
    const files = await q<{ id: string; kind: string; org_id: string }>(`select id, kind, org_id from files`);
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.kind === 'statement_pdf')).toBe(true);
    expect(files.map((f) => f.id).sort()).toEqual(render.map((r) => r.payload.fileId).sort());

    const mail = await q<{
      org_id: string;
      payload: { month: string; buildingId: string; buildingName: string };
    }>(`select org_id, payload from outbox where type = 'statement.monthly'`);
    expect(mail).toHaveLength(2);
    expect(mail.find((m) => m.payload.buildingId === x1)).toMatchObject({
      org_id: x.id,
      payload: { month: '2026-02', buildingName: 'X1' },
    });
    expect(mail.find((m) => m.payload.buildingId === y1)!.org_id).toBe(y.id);

    // review B1: the email must link to the exact PDF the job rendered
    const mailFull = await q<{
      org_id: string;
      payload: { buildingId: string; fileId: string; link: string };
    }>(`select org_id, payload from outbox where type = 'statement.monthly'`);
    for (const m of mailFull) {
      const r = render.find((x) => x.payload.buildingId === m.payload.buildingId)!;
      expect(m.payload.fileId).toBe(r.payload.fileId);
      expect(m.payload.link).toBe(`/l/reports?statement=${m.payload.fileId}&org=${m.org_id}`);
    }

    const runs = await q<{ status: string; details: { statementsQueued: number } }>(
      `select status, details from job_runs where job = 'monthlyStatements'`,
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'ok', details: { statementsQueued: 2 } });
  });

  it('is idempotent: a second run for the same month queues nothing', async () => {
    const o = await makeOrg();
    await makeBuilding(o.id);
    expect((await runMonthlyStatements(jobCtx(FIRST_OF_MARCH))).statementsQueued).toBe(1);
    expect((await runMonthlyStatements(jobCtx(FIRST_OF_MARCH))).statementsQueued).toBe(0);
    expect(await q(`select 1 from outbox where type = 'pdf.render'`)).toHaveLength(1);
    expect(await q(`select 1 from outbox where type = 'statement.monthly'`)).toHaveLength(1);
    expect(await q(`select 1 from files`)).toHaveLength(1);
  });

  it('a new month queues a new statement; January run reports December of the previous year', async () => {
    const o = await makeOrg();
    await makeBuilding(o.id);
    await runMonthlyStatements(jobCtx(FIRST_OF_MARCH));
    const res = await runMonthlyStatements(jobCtx('2026-03-31T20:30:00.000Z')); // 2026-04-01 02:30 Dhaka
    expect(res.statementsQueued).toBe(1);
    const jan = await runMonthlyStatements(jobCtx('2026-12-31T20:30:00.000Z')); // 2027-01-01 02:30 Dhaka
    expect(jan.statementsQueued).toBe(1);
    const months = await q<{ m: string }>(
      `select payload->>'month' as m from outbox where type='pdf.render' order by 1`,
    );
    expect(months.map((r) => r.m)).toEqual(['2026-02', '2026-03', '2026-12']);
  });

  it('a building of an org that is reactivated is included again', async () => {
    const o = await makeOrg();
    await makeBuilding(o.id);
    await q(`update organizations set status = 'suspended' where id = $1`, [o.id]);
    expect((await runMonthlyStatements(jobCtx(FIRST_OF_MARCH))).statementsQueued).toBe(0);
    await q(`update organizations set status = 'active' where id = $1`, [o.id]);
    expect((await runMonthlyStatements(jobCtx(FIRST_OF_MARCH))).statementsQueued).toBe(1);
  });
});
