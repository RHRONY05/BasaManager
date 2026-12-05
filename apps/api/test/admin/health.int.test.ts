import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrgWithLease } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { landlordOf } from '../helpers/roles';
import { makeAdmin } from './admin-helpers';

/**
 * V14 X3: GET /api/admin/health (platform admin only), from the admin_health view.
 *   200 { data: {
 *     jobRuns:        HealthItem[]   // kind job_run, newest first (by `at`), at most 50
 *     failedOutbox:   HealthItem[]   // outbox rows with status failed
 *     flaggedIntents: HealthItem[]   // payment_intents with status flagged
 *     stuckIntents:   HealthItem[]   // payment_intents still 'initiated' 30+ minutes after creation
 *     counts: { orgs, suspendedOrgs, outboxPending, outboxFailed }
 *   } }
 *   HealthItem = { id, orgId: string|null, name, status, attempts: number|null, at, finishedAt: string|null }
 *   (the view's columns, camelCased: no payloads, errors, amounts or emails)
 */
describe('V14: GET /api/admin/health (X3)', () => {
  let ctx: TestCtx;
  let admin: Awaited<ReturnType<typeof makeAdmin>>;
  let w: Awaited<ReturnType<typeof makeOrgWithLease>>;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    w = await makeOrgWithLease();
    admin = await makeAdmin(ctx);
  });

  async function intent(status: string, minutesOld: number, tran: string): Promise<string> {
    const r = await q<{ id: string }>(
      `insert into payment_intents (org_id, lease_id, tran_id, amount_poisha, status, created_by, created_at, updated_at)
       values ($1,$2,$3,987654321,$4,$5, now() - ($6 || ' minutes')::interval, now() - ($6 || ' minutes')::interval) returning id`,
      [w.id, w.leaseId, tran, status, w.landlordUserId, String(minutesOld)],
    );
    return r[0]!.id;
  }

  it('reports job runs (50 newest), failed outbox, flagged and stuck intents, and counts', async () => {
    for (let i = 0; i < 55; i++) {
      await q(
        `insert into job_runs (job, started_at, finished_at, status) values ($1, now() - ($2 || ' minutes')::interval, now(), 'ok')`,
        [i === 0 ? 'newestJob' : `job${i}`, String(i)],
      );
    }
    await q(
      `insert into outbox (org_id, type, payload, status, attempts, last_error) values
       ($1,'bill.issued','{"secret":"SECRET-PAYLOAD"}','failed',5,'smtp boom'),
       ($1,'payment.confirmed','{}','failed',3,'smtp boom'),
       ($1,'bill.issued','{}','pending',0,null),
       ($1,'bill.issued','{}','done',1,null)`,
      [w.id],
    );
    const flagged = await intent('flagged', 120, 'TRAN-FLAGGED');
    const stuck = await intent('initiated', 31, 'TRAN-STUCK');
    await intent('initiated', 5, 'TRAN-FRESH'); // not stuck yet
    await intent('confirmed', 300, 'TRAN-OK'); // healthy

    const res = await admin.agent.get('/api/admin/health');
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.jobRuns).toHaveLength(50);
    expect(d.jobRuns[0]).toMatchObject({ name: 'newestJob', status: 'ok' });
    expect(d.failedOutbox).toHaveLength(2);
    expect(d.failedOutbox.map((o: { name: string }) => o.name).sort()).toEqual([
      'bill.issued',
      'payment.confirmed',
    ]);
    expect(d.failedOutbox.every((o: { orgId: string }) => o.orgId === w.id)).toBe(true);
    expect(d.flaggedIntents.map((i: { id: string }) => i.id)).toEqual([flagged]);
    expect(d.stuckIntents.map((i: { id: string }) => i.id)).toEqual([stuck]);
    // counts: 1 org, 0 suspended, 1 pending outbox row, 2 failed
    expect(d.counts).toEqual({ orgs: 1, suspendedOrgs: 0, outboxPending: 1, outboxFailed: 2 });
    // never the payload, the error text or the amount
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('SECRET-PAYLOAD');
    expect(text).not.toContain('smtp boom');
    expect(text).not.toContain('987654321');
  });

  it('an empty system returns empty lists and zero counts', async () => {
    const res = await admin.agent.get('/api/admin/health');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      jobRuns: [],
      failedOutbox: [],
      flaggedIntents: [],
      stuckIntents: [],
      counts: { orgs: 1, suspendedOrgs: 0, outboxPending: 0, outboxFailed: 0 },
    });
  });

  it('counts suspended orgs', async () => {
    await q(`update organizations set status = 'suspended' where id = $1`, [w.id]);
    const res = await admin.agent.get('/api/admin/health');
    expect(res.body.data.counts).toMatchObject({ orgs: 1, suspendedOrgs: 1 });
  });

  it('non-admin 403, anonymous 401', async () => {
    const ll = await landlordOf(ctx, w);
    const res = await ll.agent.get('/api/admin/health');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    expect((await request(ctx.app).get('/api/admin/health')).status).toBe(401);
  });
});
