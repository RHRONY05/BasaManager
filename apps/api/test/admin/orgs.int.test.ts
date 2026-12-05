import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, makeBill, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf } from '../helpers/roles';
import { makeAdmin } from './admin-helpers';

/**
 * V14 X1: GET /api/admin/orgs?cursor=&q=&limit=   (platform admin only, no X-Org-Id)
 *   200 { data: AdminOrg[], page: { nextCursor } }  read from the admin_org_overview view
 *   AdminOrg = { id, name, slug, status, isDemo, createdAt, buildingCount, unitCount, activeLeaseCount, memberCount }
 *   EXACTLY these keys: usage numbers only, nothing financial or personal (no emails, names of people, amounts).
 *   q = case-insensitive substring of name or slug. Order: createdAt desc, id desc. Cursor is opaque.
 */
const KEYS = [
  'activeLeaseCount',
  'buildingCount',
  'createdAt',
  'id',
  'isDemo',
  'memberCount',
  'name',
  'slug',
  'status',
  'unitCount',
];

describe('V14: GET /api/admin/orgs (X1)', () => {
  let ctx: TestCtx;
  let alpha: Org;
  let beta: Org;
  let admin: Awaited<ReturnType<typeof makeAdmin>>;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    alpha = await makeOrg({ name: 'Alpha Homes' });
    beta = await makeOrg({ name: 'Beta Towers' });
    // Alpha: 2 buildings (1 archived -> 1), 3 units (1 archived -> 2), leases active + notice + ended -> 2 live,
    // members: landlord + caretaker (active) + a removed tenant -> 2 active
    const b1 = await makeBuilding(alpha.id);
    const b2 = await makeBuilding(alpha.id);
    await q(`update buildings set archived_at = now() where id = $1`, [b2]);
    const u1 = await makeUnit(alpha.id, b1);
    const u2 = await makeUnit(alpha.id, b1);
    const u3 = await makeUnit(alpha.id, b1);
    await q(`update units set archived_at = now() where id = $1`, [u3]);
    const lActive = await makeLease(alpha.id, u1, alpha.landlordUserId, { status: 'active' });
    await makeLease(alpha.id, u2, alpha.landlordUserId, { status: 'notice' });
    await makeLease(alpha.id, u3, alpha.landlordUserId, { status: 'ended' });
    await makeBill(alpha.id, lActive, { totalPoisha: 123_456_789 }); // financial data that must never be exposed
    await actorIn(ctx, alpha.id, 'caretaker', { buildingIds: [b1] });
    const removed = await actorIn(ctx, alpha.id, 'tenant');
    await q(`update memberships set status = 'removed' where id = $1`, [removed.membershipId]);
    admin = await makeAdmin(ctx);
  });

  it('lists orgs with usage numbers computed by hand', async () => {
    const res = await admin.agent.get('/api/admin/orgs');
    expect(res.status).toBe(200);
    const a = res.body.data.find((o: { id: string }) => o.id === alpha.id);
    expect(a).toMatchObject({
      name: 'Alpha Homes',
      status: 'active',
      isDemo: false,
      buildingCount: 1,
      unitCount: 2,
      activeLeaseCount: 2,
      memberCount: 2,
    });
    const b = res.body.data.find((o: { id: string }) => o.id === beta.id);
    expect(b).toMatchObject({ buildingCount: 0, unitCount: 0, activeLeaseCount: 0, memberCount: 1 });
    expect(res.body.page).toHaveProperty('nextCursor');
  });

  it('exposes exactly the usage fields: no financial or personal data', async () => {
    const res = await admin.agent.get('/api/admin/orgs');
    for (const o of res.body.data) expect(Object.keys(o).sort()).toEqual(KEYS);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('123456789');
    expect(text).not.toMatch(/poisha/i);
    expect(text).not.toContain('@test.local'); // no emails
    expect(text).not.toContain('Landlord'); // landlord's full name
  });

  it('q filters by name or slug, case-insensitively', async () => {
    const byName = await admin.agent.get('/api/admin/orgs?q=alPHA');
    expect(byName.body.data.map((o: { id: string }) => o.id)).toEqual([alpha.id]);
    const none = await admin.agent.get('/api/admin/orgs?q=zzz-nothing');
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual([]);
  });

  it('cursor pagination: limit=1 walks all orgs once, no duplicates', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const url: string = `/api/admin/orgs?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await admin.agent.get(url);
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeLessThanOrEqual(1);
      seen.push(...res.body.data.map((o: { id: string }) => o.id));
      cursor = res.body.page.nextCursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect([...seen].sort()).toEqual([alpha.id, beta.id].sort());
  });

  it('non-admins get 403 (landlord, caretaker, tenant), anonymous gets 401', async () => {
    const ll = await landlordOf(ctx, alpha);
    const ct = await actorIn(ctx, alpha.id, 'caretaker');
    const t = await actorIn(ctx, alpha.id, 'tenant');
    for (const a of [ll, ct, t]) {
      const res = await a.agent.get('/api/admin/orgs');
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    const anon = await request(ctx.app).get('/api/admin/orgs');
    expect(anon.status).toBe(401);
  });
});
