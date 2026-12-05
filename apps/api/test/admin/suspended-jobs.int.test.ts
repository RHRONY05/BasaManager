import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pino from 'pino';
import { createPrisma, type Db } from '../../src/config/db';
import { workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { runGenerateBills } from '../../../worker/src/jobs/generateBills.js';

/**
 * V14 X2: "Cron jobs skip that org" (03 Lifecycle: "jobs skip it"). Proved on generateBills with real buildings:
 * two orgs with a building whose bill_day is today; the suspended org's building is not processed
 * (result.buildings counts only buildings of orgs with status 'active'). Reactivating makes it run again.
 * Every other per-org job (applyLateFees, issueReminders, autoCloseRequests, monthlyStatements) must apply the same filter.
 */
describe('V14: worker jobs skip suspended orgs', () => {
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

  const jobCtx = () => ({
    prisma,
    redis: {} as never,
    logger: pino({ level: 'silent' }),
    now: () => new Date('2026-03-01T04:00:00.000Z'), // 2026-03-01 10:00 Asia/Dhaka
  });

  it('generateBills processes only the active org', async () => {
    const active = await makeOrg();
    const suspended = await makeOrg();
    for (const o of [active, suspended]) {
      const b = await makeBuilding(o.id, { billDay: 1 });
      await makeLease(o.id, await makeUnit(o.id, b), o.landlordUserId);
    }
    await q(`update organizations set status = 'suspended' where id = $1`, [suspended.id]);

    const res = await runGenerateBills(jobCtx());
    expect(res.buildings).toBe(1);
    const billed = await q<{ org_id: string }>(`select distinct org_id from bills`);
    expect(billed.map((r) => r.org_id)).not.toContain(suspended.id);
    expect(await q(`select 1 from bills where org_id = $1`, [suspended.id])).toHaveLength(0);
  });

  it('after reactivation the org is processed again', async () => {
    const o = await makeOrg();
    const b = await makeBuilding(o.id, { billDay: 1 });
    await makeLease(o.id, await makeUnit(o.id, b), o.landlordUserId);
    await q(`update organizations set status = 'suspended' where id = $1`, [o.id]);
    expect((await runGenerateBills(jobCtx())).buildings).toBe(0);
    await q(`update organizations set status = 'active' where id = $1`, [o.id]);
    expect((await runGenerateBills(jobCtx())).buildings).toBe(1);
  });
});
