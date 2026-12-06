import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import {
  makeOrg,
  makeBuilding,
  makeUnit,
  makeLease,
  makeBill,
  makePayment,
  makeMaintenanceRequest,
  type Org,
} from '../helpers/factories';
import {
  buildTestApp,
  resetAll,
  newAgent,
  loginAs,
  insertUser,
  PASSWORD,
  sessionsOfUser,
  type TestCtx,
} from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { storage } from '../../src/config/storage';

/**
 * V15 A8 interface (04-API "Account", 03 "Lifecycle & deletion", 06 `/account`; defined by the test-designer):
 *
 *   DELETE /api/me   body { password: string, confirmation: 'DELETE' }      (any signed-in user)
 *     -> 200 { data: { deleted: true } }, the session cookies are cleared.
 *     400 VALIDATION_FAILED   `confirmation` missing or not exactly 'DELETE' (checked before the password)
 *     401 INVALID_CREDENTIALS wrong password (also for an account without a password); nothing changes
 *     401                     no session
 *     409 LANDLORD_MUST_TRANSFER  the user is the active landlord of an organisation (03: "must ask admin"); the
 *                             simplest safe rule, nothing at all is changed
 *
 *   One transaction, for everybody else:
 *     users: email = 'deleted+<user id>@invalid', full_name = 'Former user #<first 8 chars of the user id>'
 *            (03 + 08 AC; 01 A8's "Former tenant #id" wording is the same idea, 03 is the data contract),
 *            phone = null, password_hash = null, deleted_at = now(). The row itself is kept (history FKs).
 *     deleted rows: sessions, oauth_accounts, push_subscriptions, notification_preferences, auth_tokens of the user.
 *     memberships -> status 'removed' in every org; caretaker_buildings rows of those memberships deleted.
 *     documents deleted WITH their files rows and stored objects: (a) every document the user uploaded,
 *            (b) the `nid_front` / `nid_back` documents of leases on which the user is the ONLY tenant.
 *            Other documents (agreements uploaded by the landlord, NIDs of leases with co-tenants) stay.
 *     kept untouched: leases, lease_tenants, bills, bill_lines, payments, receipts, credit/deposit entries,
 *            maintenance requests and events. Live leases stay live (the landlord ends them).
 *     open sockets of the user are disconnected (session:revoked), like logout-all.
 */
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);

describe('V15 A8: DELETE /api/me (account deletion)', () => {
  let ctx: TestCtx;
  let org: Org;
  let buildingId: string;
  let unitId: string;
  let leaseId: string;
  let landlord: Actor;
  let tenant: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    buildingId = await makeBuilding(org.id);
    unitId = await makeUnit(org.id, buildingId, { label: 'A1' });
    leaseId = await makeLease(org.id, unitId, org.landlordUserId, { status: 'active' });
    landlord = await landlordOf(ctx, org);
    tenant = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
      [org.id, leaseId, tenant.membershipId],
    );
  });

  const del = (
    a: { agent: { delete: (u: string) => request.Test } },
    body: object = { password: PASSWORD, confirmation: 'DELETE' },
  ) => a.agent.delete('/api/me').send(body);
  const shortName = (id: string) => `Former user #${id.slice(0, 8)}`;
  const userRow = async (id: string) =>
    (
      await q<{
        email: string;
        full_name: string;
        phone: string | null;
        password_hash: string | null;
        deleted_at: Date | null;
      }>(`select email::text as email, full_name, phone, password_hash, deleted_at from users where id=$1`, [
        id,
      ])
    )[0]!;
  const storedObjectExists = (publicId: string) =>
    storage.read(publicId).then(
      () => true,
      () => false,
    );
  const upload = async (a: Actor) => {
    const up = await a.agent.post('/api/files').field('kind', 'document').attach('file', PDF, {
      filename: 'nid.pdf',
      contentType: 'application/pdf',
    });
    expect(up.status).toBe(201);
    const fileId = up.body.data.fileId as string;
    const publicId = (await q<{ public_id: string }>(`select public_id from files where id=$1`, [fileId]))[0]!
      .public_id;
    return { fileId, publicId };
  };
  const attach = async (a: Actor, lease: string, kind: string) => {
    const f = await upload(a);
    const res = await a.agent.post(`/api/leases/${lease}/documents`).send({ kind, fileId: f.fileId });
    expect(res.status).toBe(201);
    return { ...f, documentId: res.body.data.id as string };
  };

  it('anonymises the user, kills sessions and clears personal rows; wrong inputs change nothing', async () => {
    await q(`update users set phone = '01700000000' where id = $1`, [tenant.userId]);
    await q(`insert into oauth_accounts (user_id, provider, provider_user_id) values ($1,'google','g-123')`, [
      tenant.userId,
    ]);
    await q(
      `insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1,'https://fcm.googleapis.com/x','k','a')`,
      [tenant.userId],
    );
    await q(
      `insert into notification_preferences (user_id, type, channel, enabled) values ($1,'bill.issued','email',false)`,
      [tenant.userId],
    );
    await q(
      `insert into auth_tokens (kind, user_id, token_hash, expires_at) values ('password_reset',$1,'\\x0102',now()+interval '1 day')`,
      [tenant.userId],
    );
    const other = await loginAs(newAgent(ctx), tenant.email, tenant.password); // second device
    expect((await sessionsOfUser(tenant.userId)).length).toBeGreaterThanOrEqual(2);

    const res = await del(tenant);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ deleted: true });

    const u = await userRow(tenant.userId);
    expect(u.email).toBe(`deleted+${tenant.userId}@invalid`);
    expect(u.full_name).toBe(shortName(tenant.userId));
    expect(u.phone).toBeNull();
    expect(u.password_hash).toBeNull();
    expect(u.deleted_at).not.toBeNull();

    for (const t of [
      'sessions',
      'oauth_accounts',
      'push_subscriptions',
      'notification_preferences',
      'auth_tokens',
    ]) {
      expect(await q(`select 1 from ${t} where user_id=$1`, [tenant.userId]), t).toHaveLength(0);
    }
    expect(
      (await q<{ status: string }>(`select status from memberships where id=$1`, [tenant.membershipId]))[0]!
        .status,
    ).toBe('removed');

    // every old session is dead, on every device; the old credentials no longer sign in
    expect((await tenant.agent.get('/api/me')).status).toBe(401);
    expect((await other.get('/api/me')).status).toBe(401);
    const login = await newAgent(ctx)
      .post('/api/auth/login')
      .send({ email: tenant.email, password: tenant.password });
    expect(login.status).toBe(401);

    // the freed e-mail address can register again as a brand-new user
    const again = await insertUser({ email: tenant.email });
    expect(again.id).not.toBe(tenant.userId);
  });

  it('wrong password: 401 INVALID_CREDENTIALS, nothing changed; missing/wrong confirmation: 400', async () => {
    const bad = await del(tenant, { password: 'Wrong-Password-1!', confirmation: 'DELETE' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
    for (const body of [
      { password: PASSWORD },
      { password: PASSWORD, confirmation: 'delete' },
      { password: PASSWORD, confirmation: 'DELETE ' },
      { password: PASSWORD, confirmation: '' },
      { confirmation: 'DELETE' },
      {},
    ]) {
      const res = await del(tenant, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
    const u = await userRow(tenant.userId);
    expect(u.deleted_at).toBeNull();
    expect(u.email).toBe(tenant.email);
    expect((await tenant.agent.get('/api/me')).status).toBe(200);
  });

  it('an account without a password (Google only) cannot be deleted with a made-up password', async () => {
    await q(`update users set password_hash = null where id = $1`, [tenant.userId]);
    const res = await del(tenant, { password: PASSWORD, confirmation: 'DELETE' });
    expect(res.status).toBe(401);
    expect((await userRow(tenant.userId)).deleted_at).toBeNull();
  });

  it('401 without a session', async () => {
    const res = await newAgent(ctx).delete('/api/me').send({ password: PASSWORD, confirmation: 'DELETE' });
    expect(res.status).toBe(401);
  });

  it('the landlord still sees bills and payments, now under "Former user #…" with an anonymised e-mail', async () => {
    const bill = await makeBill(org.id, leaseId, { periodMonth: '2027-01-01', totalPoisha: 1500000 });
    const pay = await makePayment(org.id, leaseId, tenant.userId, { amountPoisha: 700000 });
    const req = await makeMaintenanceRequest(org.id, buildingId, unitId, leaseId, tenant.userId);

    expect((await del(tenant)).status).toBe(200);

    const hist = await landlord.agent.get(`/api/tenants/${tenant.membershipId}/history`);
    expect(hist.status).toBe(200);
    expect(hist.body.data.tenant.fullName).toBe(shortName(tenant.userId));
    expect(hist.body.data.tenant.email).toBe(`deleted+${tenant.userId}@invalid`);
    expect(hist.body.data.bills.map((b: { id: string }) => b.id)).toEqual([bill]);
    expect(hist.body.data.payments).toEqual([expect.objectContaining({ id: pay, amountPoisha: 700000 })]);

    const lease = await landlord.agent.get(`/api/leases/${leaseId}`);
    expect(lease.status).toBe(200);
    expect(lease.body.data.status).toBe('active'); // the landlord ends it
    expect(lease.body.data.tenants).toEqual([
      expect.objectContaining({ membershipId: tenant.membershipId, fullName: shortName(tenant.userId) }),
    ]);

    // nothing financial or historical was deleted
    expect(await q(`select 1 from payments where id=$1`, [pay])).toHaveLength(1);
    expect(await q(`select 1 from bills where id=$1`, [bill])).toHaveLength(1);
    expect(await q(`select 1 from maintenance_requests where id=$1`, [req])).toHaveLength(1);
    expect(await q(`select 1 from lease_tenants where lease_id=$1`, [leaseId])).toHaveLength(1);
  });

  it('NID documents of a sole tenant are gone (rows, files rows, stored objects); the landlord agreement stays', async () => {
    const front = await attach(landlord, leaseId, 'nid_front');
    const back = await attach(landlord, leaseId, 'nid_back');
    const agreement = await attach(landlord, leaseId, 'agreement');
    const mine = await attach(tenant, leaseId, 'other'); // uploaded by the deleting user
    for (const f of [front, back, agreement, mine]) expect(await storedObjectExists(f.publicId)).toBe(true);

    expect((await del(tenant)).status).toBe(200);

    for (const f of [front, back, mine]) {
      expect(await q(`select 1 from documents where id=$1`, [f.documentId]), 'document row').toHaveLength(0);
      expect(await q(`select 1 from files where id=$1`, [f.fileId]), 'files row').toHaveLength(0);
      expect(await storedObjectExists(f.publicId), 'stored object').toBe(false);
    }
    expect(await q(`select 1 from documents where id=$1`, [agreement.documentId])).toHaveLength(1);
    expect(await q(`select 1 from files where id=$1`, [agreement.fileId])).toHaveLength(1);
    expect(await storedObjectExists(agreement.publicId)).toBe(true);
  });

  it('NID documents of a lease that has a co-tenant are kept when one tenant leaves', async () => {
    const co = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,false)`,
      [org.id, leaseId, co.membershipId],
    );
    const front = await attach(landlord, leaseId, 'nid_front');
    expect((await del(tenant)).status).toBe(200);
    expect(await q(`select 1 from documents where id=$1`, [front.documentId])).toHaveLength(1);
    expect(await storedObjectExists(front.publicId)).toBe(true);
    expect((await userRow(co.userId)).deleted_at).toBeNull();
  });

  it('when the second co-tenant deletes too, the lease NID documents and files are gone (review 1, decision 6)', async () => {
    const co = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,false)`,
      [org.id, leaseId, co.membershipId],
    );
    const front = await attach(landlord, leaseId, 'nid_front');
    const back = await attach(landlord, leaseId, 'nid_back');
    expect((await del(tenant)).status).toBe(200);
    expect(await q(`select 1 from documents where id=$1`, [front.documentId])).toHaveLength(1);
    // "sole tenant" = no other lease tenant whose user is not deleted: now the last one leaves
    expect((await del(co)).status).toBe(200);
    for (const f of [front, back]) {
      expect(await q(`select 1 from documents where id=$1`, [f.documentId]), 'document').toHaveLength(0);
      expect(await q(`select 1 from files where id=$1`, [f.fileId]), 'files row').toHaveLength(0);
      expect(await storedObjectExists(f.publicId), 'stored object').toBe(false);
    }
  });

  it('a user in several organisations is removed from all of them', async () => {
    const orgB = await makeOrg();
    const bB = await makeBuilding(orgB.id);
    const m2 = await q<{ id: string }>(
      `insert into memberships (org_id, user_id, role, status) values ($1,$2,'caretaker','active') returning id`,
      [orgB.id, tenant.userId],
    );
    await q(`insert into caretaker_buildings (org_id, membership_id, building_id) values ($1,$2,$3)`, [
      orgB.id,
      m2[0]!.id,
      bB,
    ]);
    expect((await del(tenant)).status).toBe(200);
    const rows = await q<{ status: string }>(`select status from memberships where user_id=$1`, [
      tenant.userId,
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === 'removed')).toBe(true);
    expect(await q(`select 1 from caretaker_buildings where membership_id=$1`, [m2[0]!.id])).toHaveLength(0);
  });

  it('a caretaker can delete their account; their assignments go and events they authored stay', async () => {
    const care = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [buildingId] });
    const req = await makeMaintenanceRequest(org.id, buildingId, unitId, leaseId, tenant.userId);
    await q(
      `insert into maintenance_events (org_id, request_id, actor_id, kind, body) values ($1,$2,$3,'comment','On my way')`,
      [org.id, req, care.userId],
    );
    expect((await del(care)).status).toBe(200);
    expect(
      await q(`select 1 from caretaker_buildings where membership_id=$1`, [care.membershipId]),
    ).toHaveLength(0);
    expect(await q(`select 1 from maintenance_events where actor_id=$1`, [care.userId])).toHaveLength(1);
  });

  describe('landlord who owns an organisation', () => {
    it('409 LANDLORD_MUST_TRANSFER, nothing is changed (they must ask the platform admin)', async () => {
      const res = await del(landlord);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(ErrorCode.LANDLORD_MUST_TRANSFER);
      const u = await userRow(landlord.userId);
      expect(u.deleted_at).toBeNull();
      expect(u.email).toBe(landlord.email);
      expect(u.password_hash).not.toBeNull();
      expect((await landlord.agent.get('/api/me')).status).toBe(200);
      expect(
        (
          await q<{ status: string }>(`select status from memberships where id=$1`, [landlord.membershipId])
        )[0]!.status,
      ).toBe('active');
    });

    it('the wrong password is still 401 first (no information leak about ownership)', async () => {
      const res = await del(landlord, { password: 'Wrong-Password-1!', confirmation: 'DELETE' });
      expect(res.status).toBe(401);
    });
  });

  it('two concurrent deletions with the same session: one 200, the other 401, one clean anonymisation', async () => {
    const [a, b] = await Promise.all([del(tenant), del(tenant)]);
    expect([a.status, b.status].sort()).toEqual([200, 401]);
    const u = await userRow(tenant.userId);
    expect(u.email).toBe(`deleted+${tenant.userId}@invalid`);
    expect(u.full_name).toBe(shortName(tenant.userId));
  });
});
