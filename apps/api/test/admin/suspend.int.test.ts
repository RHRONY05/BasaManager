import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, loginAs, newAgent, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { makeAdmin } from './admin-helpers';

/**
 * V14 X2: POST /api/admin/orgs/:id/suspend {reason}  and  POST /api/admin/orgs/:id/reactivate {reason?}
 *   200 { data: { id, status: 'suspended' | 'active' } }
 *   suspend: reason 3..500 chars required (400 VALIDATION_FAILED); org already suspended -> 409 INVALID_TRANSITION;
 *            unknown org id -> 404; writes ONE outbox row type 'org.suspended' (same tx) with org_id NULL (admin context) and
 *            payload { orgId, reason, orgName, recipientUserIds: [<landlord user id>] }
 *   reactivate: org not suspended -> 409 INVALID_TRANSITION; unknown -> 404; sends no email in V14
 *               (the outbox type list has no 'org.reactivated'); optional reason.
 *   While suspended: every org-scoped route (those needing X-Org-Id) answers 423 ORG_SUSPENDED for ALL roles of
 *   that org, including GET reads. Sign-in, /me, /auth/* and other orgs keep working; nothing is deleted.
 */
describe('V14: admin suspend / reactivate (X2)', () => {
  let ctx: TestCtx;
  let org: Org;
  let other: Org;
  let admin: Awaited<ReturnType<typeof makeAdmin>>;
  let landlord: Actor;
  let caretaker: Actor;
  let tenant: Actor;
  let otherLandlord: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg({ name: 'Gamma Estates' });
    other = await makeOrg({ name: 'Delta Estates' });
    const b = await makeBuilding(org.id);
    landlord = await landlordOf(ctx, org);
    caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b] });
    tenant = await actorIn(ctx, org.id, 'tenant');
    otherLandlord = await landlordOf(ctx, other);
    admin = await makeAdmin(ctx);
  });

  const suspend = (id: string, body: unknown = { reason: 'Unpaid subscription' }) =>
    admin.agent.post(`/api/admin/orgs/${id}/suspend`).send(body as object);

  it('suspends: status stored, one org.suspended outbox row addressed to the landlord, nothing deleted', async () => {
    const res = await suspend(org.id, { reason: 'Terms violation reported' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: org.id, status: 'suspended' });
    expect(
      (await q<{ status: string }>(`select status from organizations where id=$1`, [org.id]))[0]!.status,
    ).toBe('suspended');
    const rows = await q<{
      org_id: string | null;
      payload: { orgId: string; reason: string; orgName: string; recipientUserIds: string[] };
    }>(`select org_id, payload from outbox where type = 'org.suspended'`);
    expect(rows).toHaveLength(1);
    // admin context has no org (RLS insert policy: org_id NULL or the tx org): the target is in the payload
    expect(rows[0]!.org_id).toBeNull();
    expect(rows[0]!.payload.orgId).toBe(org.id);
    expect(rows[0]!.payload.reason).toBe('Terms violation reported');
    expect(rows[0]!.payload.orgName).toBe('Gamma Estates');
    expect(rows[0]!.payload.recipientUserIds).toEqual([org.landlordUserId]);
    expect(await q(`select 1 from buildings where org_id=$1`, [org.id])).toHaveLength(1);
    expect(await q(`select 1 from memberships where org_id=$1 and status='active'`, [org.id])).toHaveLength(
      3,
    );
  });

  it('members can still sign in and read /me, but every org route answers 423 ORG_SUSPENDED', async () => {
    await suspend(org.id);
    // sign in again from scratch (a fresh session after the suspension)
    const fresh = (await loginAs(newAgent(ctx), landlord.email, landlord.password)).set('X-Org-Id', org.id);
    const me = await fresh.get('/api/me');
    expect(me.status).toBe(200);
    for (const [name, a] of [
      ['landlord', landlord],
      ['caretaker', caretaker],
      ['tenant', tenant],
    ] as const) {
      const res = await a.agent.get('/api/notifications/unread-count').set('X-Org-Id', org.id);
      void name;
      expect(res.status, `${name} on /notifications`).toBe(200); // user-scoped route, not org-scoped: still works
    }
    const l = await landlord.agent.get('/api/buildings');
    expect(l.status).toBe(423);
    expect(l.body.error.code).toBe(ErrorCode.ORG_SUSPENDED);
    const c = await caretaker.agent.get('/api/buildings');
    expect(c.status).toBe(423);
    expect(c.body.error.code).toBe(ErrorCode.ORG_SUSPENDED);
    const t = await tenant.agent.get('/api/dashboard/tenant');
    expect(t.status).toBe(423);
    expect(t.body.error.code).toBe(ErrorCode.ORG_SUSPENDED);
    const w = await landlord.agent.post('/api/buildings').send({ name: 'x' });
    expect(w.status).toBe(423);
  });

  it('other organisations are unaffected', async () => {
    expect((await suspend(org.id)).status).toBe(200);
    const res = await otherLandlord.agent.get('/api/buildings');
    expect(res.status).toBe(200);
  });

  it('reactivate restores access and sends no email', async () => {
    await suspend(org.id);
    const before = (await q(`select 1 from outbox`)).length;
    const res = await admin.agent.post(`/api/admin/orgs/${org.id}/reactivate`).send({ reason: 'Paid up' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: org.id, status: 'active' });
    expect((await landlord.agent.get('/api/buildings')).status).toBe(200);
    expect((await q(`select 1 from outbox`)).length).toBe(before);
  });

  it('state errors: suspending twice and reactivating an active org are 409 INVALID_TRANSITION', async () => {
    const re = await admin.agent.post(`/api/admin/orgs/${org.id}/reactivate`).send({});
    expect(re.status).toBe(409);
    expect(re.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
    expect((await suspend(org.id)).status).toBe(200);
    const again = await suspend(org.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
    expect(await q(`select 1 from outbox where type='org.suspended'`)).toHaveLength(1);
  });

  it('validation: reason missing, empty or too short is 400; unknown org is 404; bad uuid is 400', async () => {
    for (const body of [{}, { reason: '' }, { reason: 'ab' }, { reason: 'x'.repeat(501) }]) {
      const res = await suspend(org.id, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const missing = await suspend('00000000-0000-4000-8000-000000000000');
    expect(missing.status).toBe(404);
    const bad = await suspend('not-a-uuid');
    expect(bad.status).toBe(400);
    expect(
      (await q<{ status: string }>(`select status from organizations where id=$1`, [org.id]))[0]!.status,
    ).toBe('active');
    expect(await q(`select 1 from outbox where type='org.suspended'`)).toHaveLength(0);
  });

  it('only a platform admin: landlord of that org, other landlord, tenant get 403; anonymous 401', async () => {
    for (const a of [landlord, otherLandlord, tenant]) {
      for (const path of ['suspend', 'reactivate']) {
        const res = await a.agent.post(`/api/admin/orgs/${org.id}/${path}`).send({ reason: 'let me in' });
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      }
    }
    expect(
      (await q<{ status: string }>(`select status from organizations where id=$1`, [org.id]))[0]!.status,
    ).toBe('active');
    const anon = await newAgent(ctx).post(`/api/admin/orgs/${org.id}/suspend`).send({ reason: 'nope nope' });
    expect([401, 403]).toContain(anon.status); // 401 expected; CSRF may answer first for a cookie-less client
  });

  it('suspended orgs show status "suspended" in the admin list', async () => {
    await suspend(org.id);
    const res = await admin.agent.get('/api/admin/orgs?q=gamma');
    expect(res.body.data[0]).toMatchObject({ id: org.id, status: 'suspended' });
  });
});
