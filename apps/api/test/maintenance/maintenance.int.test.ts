import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, makeFile, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { clock } from '../../src/lib/clock';

/**
 * Interface (V12 brief + 04-API.md "Maintenance"). All under /api, enveloped like every other route:
 *  - POST /maintenance                 T        -> 201 { data: MaintenanceRequest }
 *  - GET  /maintenance?status=&buildingId=&priority=&assignedToMe=&cursor=&limit=
 *                                      L, C, T  -> 200 { data: MaintenanceRequest[], page: { nextCursor } }
 *  - GET  /maintenance/:id             L, C, T  -> 200 { data: MaintenanceDetail } (events oldest first, allowedActions)
 *  - POST /maintenance/:id/assign      L, C     -> 200 { data: MaintenanceRequest }
 *  - POST /maintenance/:id/status      L, C, T  -> 200 { data: MaintenanceRequest }; invalid -> 409 INVALID_TRANSITION
 *  - POST /maintenance/:id/comments    L, C, T  -> 201 { data: MaintenanceEvent }; closed -> 409 INVALID_TRANSITION
 * "Exists but not yours" is 404 NOT_FOUND. Photo problems (not mine / wrong kind / already attached / >3) are
 * 400 VALIDATION_FAILED. Wrong role for a route (tenant assigning, staff creating) is 403 FORBIDDEN.
 * Outbox rows (table `outbox`): maintenance.created | maintenance.updated, payload.requestId.
 * Ordering of lists (#38): status=closed -> closed_at desc, id desc; tenant callers -> created_at desc, id desc;
 * staff otherwise -> urgent > normal > low, then oldest created_at first, then id. Cursor = id of the last item.
 *
 * Tests that expect a 404/4xx first prove the "allowed" path works (landlord detail 200, or the legitimate
 * actor succeeds), so they cannot pass just because the route is missing.
 */
const MISSING = '00000000-0000-4000-8000-000000000000';
const T0 = new Date('2026-06-01T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

type Status = 'open' | 'assigned' | 'in_progress' | 'resolved' | 'closed';

describe('V12: maintenance requests', () => {
  let ctx: TestCtx;
  let org: Org;
  let b1: string;
  let b2: string;
  let unit1: string;
  let unit2: string;
  let unit3: string;
  let lease1: string;
  let lease2: string;
  let lease3: string;
  let landlord: Actor;
  let careB1: Actor;
  let careB1b: Actor;
  let careB2: Actor;
  let tenant1: Actor;
  let tenant2: Actor;
  let tenant3: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());

  async function link(leaseId: string, a: Actor): Promise<void> {
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
      [org.id, leaseId, a.membershipId],
    );
  }

  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    b1 = await makeBuilding(org.id, { name: 'Alpha' });
    b2 = await makeBuilding(org.id, { name: 'Beta' });
    unit1 = await makeUnit(org.id, b1, { label: 'A1' });
    unit2 = await makeUnit(org.id, b1, { label: 'A2' });
    unit3 = await makeUnit(org.id, b2, { label: 'B1' });
    lease1 = await makeLease(org.id, unit1, org.landlordUserId);
    lease2 = await makeLease(org.id, unit2, org.landlordUserId);
    lease3 = await makeLease(org.id, unit3, org.landlordUserId);
    landlord = await landlordOf(ctx, org);
    careB1 = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b1] });
    careB1b = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b1] });
    careB2 = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b2] });
    tenant1 = await actorIn(ctx, org.id, 'tenant');
    tenant2 = await actorIn(ctx, org.id, 'tenant');
    tenant3 = await actorIn(ctx, org.id, 'tenant');
    await link(lease1, tenant1);
    await link(lease2, tenant2);
    await link(lease3, tenant3);
  });

  // ── helpers ────────────────────────────────────────────────────────────────────────────────────
  type Seed = {
    leaseId?: string;
    buildingId?: string;
    unitId?: string;
    createdBy?: string;
    status?: Status;
    priority?: 'low' | 'normal' | 'urgent';
    title?: string;
    createdAt?: Date;
    resolvedAt?: Date | null;
    closedAt?: Date | null;
    assignedTo?: string | null;
  };
  /** A request inserted straight into the DB (bypasses the API) with its `created` event. */
  async function seed(o: Seed = {}): Promise<string> {
    const status = o.status ?? 'open';
    const assignedTo =
      o.assignedTo !== undefined ? o.assignedTo : status === 'open' ? null : careB1.membershipId;
    const resolvedAt =
      o.resolvedAt !== undefined ? o.resolvedAt : status === 'resolved' || status === 'closed' ? T0 : null;
    const createdAt = o.createdAt ?? new Date(T0.getTime() - 30 * DAY);
    const rows = await q<{ id: string }>(
      `insert into maintenance_requests
         (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status,
          assigned_to, resolved_at, closed_at, created_at)
       values ($1,$2,$3,$4,$5,'plumbing',$6,$7,'Something is broken',$8,$9,$10,$11,$12) returning id`,
      [
        org.id,
        o.buildingId ?? b1,
        o.unitId ?? unit1,
        o.leaseId ?? lease1,
        o.createdBy ?? tenant1.userId,
        o.priority ?? 'normal',
        o.title ?? 'Leaking tap',
        status,
        assignedTo,
        resolvedAt,
        o.closedAt !== undefined ? o.closedAt : status === 'closed' ? T0 : null,
        createdAt,
      ],
    );
    const id = rows[0]!.id;
    await q(
      `insert into maintenance_events (org_id, request_id, actor_id, kind, created_at) values ($1,$2,$3,'created',$4)`,
      [org.id, id, o.createdBy ?? tenant1.userId, createdAt],
    );
    return id;
  }
  const row = async (id: string) =>
    (
      await q<{
        status: string;
        assigned_to: string | null;
        reopen_count: number;
        resolved_at: Date | null;
        closed_at: Date | null;
      }>(
        `select status, assigned_to, reopen_count, resolved_at, closed_at from maintenance_requests where id=$1`,
        [id],
      )
    )[0]!;
  const events = (id: string) =>
    q<{
      kind: string;
      from_status: string | null;
      to_status: string | null;
      body: string | null;
      file_id: string | null;
      actor_id: string;
    }>(
      `select kind, from_status, to_status, body, file_id, actor_id from maintenance_events where request_id=$1 order by created_at, id`,
      [id],
    );
  const outbox = (type: string) =>
    q<{ payload: Record<string, unknown> }>(`select payload from outbox where org_id=$1 and type=$2`, [
      org.id,
      type,
    ]);
  const count = async (table: string) =>
    Number((await q<{ n: string }>(`select count(*)::text as n from ${table}`))[0]!.n);

  const body = (o: Record<string, unknown> = {}) => ({
    leaseId: lease1,
    category: 'plumbing',
    priority: 'normal',
    title: 'Kitchen tap leaks',
    description: 'Water drips all night',
    photoFileIds: [],
    ...o,
  });
  const create = (o: Record<string, unknown> = {}, a: Actor = tenant1) =>
    a.agent.post('/api/maintenance').send(body(o));
  const detail = (id: string, a: Actor = landlord) => a.agent.get(`/api/maintenance/${id}`);
  const list = (query = '', a: Actor = landlord) => a.agent.get(`/api/maintenance${query}`);
  const assign = (id: string, membershipId: string, a: Actor = landlord) =>
    a.agent.post(`/api/maintenance/${id}/assign`).send({ membershipId });
  const move = (id: string, to: string, a: Actor, note?: string) =>
    a.agent.post(`/api/maintenance/${id}/status`).send(note === undefined ? { to } : { to, note });
  const comment = (id: string, a: Actor, o: Record<string, unknown> = {}) =>
    a.agent.post(`/api/maintenance/${id}/comments`).send({ body: 'Any update?', ...o });
  const photo = (uploadedBy: string, kind = 'maintenance_photo', orgId = org.id) =>
    makeFile(orgId, uploadedBy, kind);
  const ids = (res: { body: { data: { id: string }[] } }) => res.body.data.map((r) => r.id);
  const who = (role: string): Actor =>
    role === 'landlord' ? landlord : role === 'caretaker' ? careB1 : tenant1;

  /** Proves the landlord can see the request, so a following 404 for someone else is a real denial. */
  async function expectHidden(id: string, a: Actor): Promise<void> {
    expect((await detail(id, landlord)).status).toBe(200);
    const res = await detail(id, a);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
  }

  // ── create ─────────────────────────────────────────────────────────────────────────────────────
  describe('POST /maintenance', () => {
    it('tenant raises a request on their own active lease: 201, created event, outbox maintenance.created', async () => {
      const res = await create({ priority: 'urgent', category: 'electrical' });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        buildingId: b1,
        buildingName: 'Alpha',
        unitId: unit1,
        unitLabel: 'A1',
        leaseId: lease1,
        category: 'electrical',
        priority: 'urgent',
        title: 'Kitchen tap leaks',
        status: 'open',
        assignee: null,
        reopenCount: 0,
        resolvedAt: null,
        closedAt: null,
        photoFileIds: [],
      });
      expect(res.body.data.createdBy.id).toBe(tenant1.userId);
      const evs = await events(res.body.data.id);
      expect(evs.map((e) => e.kind)).toEqual(['created']);
      expect(evs[0]!.actor_id).toBe(tenant1.userId);
      const ob = await outbox('maintenance.created');
      expect(ob).toHaveLength(1);
      expect(ob[0]!.payload).toMatchObject({
        requestId: res.body.data.id,
        title: 'Kitchen tap leaks',
        unitLabel: 'A1',
        link: `/l/maintenance?request=${res.body.data.id}`,
      });
    });

    it('priority defaults to normal', async () => {
      const rest: Record<string, unknown> = body();
      delete rest['priority'];
      const res = await tenant1.agent.post('/api/maintenance').send(rest);
      expect(res.status).toBe(201);
      expect(res.body.data.priority).toBe('normal');
    });

    it('up to 3 own maintenance_photo files attach: one photo event each, listed in photoFileIds', async () => {
      const files = [await photo(tenant1.userId), await photo(tenant1.userId), await photo(tenant1.userId)];
      const res = await create({ photoFileIds: files });
      expect(res.status).toBe(201);
      expect([...res.body.data.photoFileIds].sort()).toEqual([...files].sort());
      const evs = await events(res.body.data.id);
      expect(evs.filter((e) => e.kind === 'created')).toHaveLength(1);
      expect(
        evs
          .filter((e) => e.kind === 'photo')
          .map((e) => e.file_id)
          .sort(),
      ).toEqual([...files].sort());
    });

    it('is atomic: a bad photo leaves no request, no events and no outbox row', async () => {
      const good = await photo(tenant1.userId);
      const bad = await photo(tenant2.userId);
      const res = await create({ photoFileIds: [good, bad] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(0);
      expect(await count('maintenance_events')).toBe(0);
      expect(await outbox('maintenance.created')).toHaveLength(0);
    });

    it('a tenant cannot raise a request on someone else lease: 404', async () => {
      // the real tenant succeeds, so the 404 below is a denial and not a missing route
      expect((await create({ leaseId: lease2 }, tenant2)).status).toBe(201);
      const res = await create({ leaseId: lease2 }, tenant1);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
      expect(await count('maintenance_requests')).toBe(1);
    });

    it('an unknown lease id is 404', async () => {
      expect((await create()).status).toBe(201);
      const res = await create({ leaseId: MISSING });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
    });

    it('more than 3 photos is 400 VALIDATION_FAILED', async () => {
      const files = await Promise.all([1, 2, 3, 4].map(() => photo(tenant1.userId)));
      const res = await create({ photoFileIds: files });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(0);
    });

    it('a photo uploaded by another user is rejected', async () => {
      const f = await photo(tenant2.userId);
      const res = await create({ photoFileIds: [f] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(0);
    });

    it('a file of the wrong kind is rejected', async () => {
      const f = await photo(tenant1.userId, 'payment_proof');
      const res = await create({ photoFileIds: [f] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(0);
    });

    it('a file of another organisation is rejected', async () => {
      const other = await makeOrg();
      const f = await photo(tenant1.userId, 'maintenance_photo', other.id);
      const res = await create({ photoFileIds: [f] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(0);
    });

    it('a photo already attached to another request is rejected', async () => {
      const f = await photo(tenant1.userId);
      expect((await create({ photoFileIds: [f] })).status).toBe(201);
      const res = await create({ photoFileIds: [f] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(1);
    });

    it('the same photo listed twice is rejected', async () => {
      expect((await create()).status).toBe(201);
      const f = await photo(tenant1.userId);
      const res = await create({ photoFileIds: [f, f] });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(await count('maintenance_requests')).toBe(1);
    });

    it('invalid body (short title, bad category, empty description) is 400 VALIDATION_FAILED', async () => {
      expect((await create()).status).toBe(201);
      for (const bad of [{ title: 'ab' }, { category: 'pests' }, { description: '' }]) {
        const res = await create(bad);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      }
    });

    it('landlord and caretaker cannot raise requests (tenant only): 403', async () => {
      expect((await create()).status).toBe(201);
      for (const a of [landlord, careB1]) {
        const res = await create({}, a);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      }
    });

    it('needs a session: 401', async () => {
      expect((await create()).status).toBe(201);
      const res = await request(ctx.app).post('/api/maintenance').set('Origin', ctx.env.APP_URL).send(body());
      expect(res.status).toBe(401);
    });
  });

  // ── list ───────────────────────────────────────────────────────────────────────────────────────
  describe('GET /maintenance', () => {
    it('tenants see only requests on their own lease', async () => {
      const r1 = await seed({ leaseId: lease1, createdBy: tenant1.userId });
      const r2 = await seed({ leaseId: lease2, unitId: unit2, createdBy: tenant2.userId });
      const res = await list('', tenant1);
      expect(res.status).toBe(200);
      expect(ids(res)).toEqual([r1]);
      expect(ids(await list('', tenant2))).toEqual([r2]);
      expect(res.body.page).toEqual({ nextCursor: null });
    });

    it('caretakers see only requests in their assigned buildings, landlord sees the whole org', async () => {
      const rA = await seed({ leaseId: lease1 });
      const rB = await seed({ leaseId: lease3, unitId: unit3, buildingId: b2, createdBy: tenant3.userId });
      expect(ids(await list('', careB1))).toEqual([rA]);
      expect(ids(await list('', careB2))).toEqual([rB]);
      expect(ids(await list('', landlord)).sort()).toEqual([rA, rB].sort());
    });

    it('another organisation sees nothing', async () => {
      await seed();
      expect((await list('', landlord)).body.data).toHaveLength(1);
      const other = await makeOrg();
      const res = await list('', await landlordOf(ctx, other));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it('filters: status, buildingId, priority', async () => {
      const open = await seed({ status: 'open', priority: 'low' });
      const prog = await seed({ status: 'in_progress', priority: 'urgent' });
      const other = await seed({
        leaseId: lease3,
        unitId: unit3,
        buildingId: b2,
        createdBy: tenant3.userId,
        priority: 'urgent',
      });
      expect(ids(await list('?status=open')).sort()).toEqual([open, other].sort());
      expect(ids(await list('?status=in_progress'))).toEqual([prog]);
      expect(ids(await list(`?buildingId=${b2}`))).toEqual([other]);
      expect(ids(await list('?priority=urgent')).sort()).toEqual([prog, other].sort());
      expect(ids(await list(`?buildingId=${b1}&priority=urgent&status=in_progress`))).toEqual([prog]);
    });

    it('assignedToMe returns only requests assigned to the calling caretaker', async () => {
      const mine = await seed({ status: 'assigned', assignedTo: careB1.membershipId });
      await seed({ status: 'assigned', assignedTo: careB1b.membershipId });
      await seed({ status: 'open' });
      const res = await list('?assignedToMe=true', careB1);
      expect(res.status).toBe(200);
      expect(ids(res)).toEqual([mine]);
      expect(ids(await list('', careB1))).toHaveLength(3);
    });

    it('an invalid filter value is 400 VALIDATION_FAILED', async () => {
      expect((await list('', landlord)).status).toBe(200);
      const res = await list('?status=nope');
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('orders urgent first, then normal, then low, oldest first inside a priority', async () => {
      const at = (d: number) => new Date(T0.getTime() - d * DAY);
      const lowOldest = await seed({ priority: 'low', createdAt: at(20) });
      const normalOld = await seed({ priority: 'normal', createdAt: at(10) });
      const urgentNew = await seed({ priority: 'urgent', createdAt: at(1) });
      const urgentOld = await seed({ priority: 'urgent', createdAt: at(5) });
      const normalNew = await seed({ priority: 'normal', createdAt: at(2) });
      expect(ids(await list())).toEqual([urgentOld, urgentNew, normalOld, normalNew, lowOldest]);
    });

    it('cursor pagination walks every item exactly once, including items sharing a timestamp', async () => {
      const same = new Date(T0.getTime() - 3 * DAY);
      const created: string[] = [];
      for (let i = 0; i < 4; i++) created.push(await seed({ priority: 'normal', createdAt: same }));
      created.push(await seed({ priority: 'urgent', createdAt: new Date(T0.getTime() - DAY) }));
      created.push(await seed({ priority: 'low', createdAt: new Date(T0.getTime() - 9 * DAY) }));
      const full = ids(await list('?limit=100'));
      expect(full).toHaveLength(6);

      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard++) {
        const res = await list(`?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        expect(res.status).toBe(200);
        expect(res.body.data.length).toBeLessThanOrEqual(2);
        seen.push(...ids(res));
        cursor = res.body.page.nextCursor;
        if (cursor === null) break;
        expect(cursor).toBe(res.body.data[res.body.data.length - 1].id);
      }
      expect(seen).toEqual(full);
      expect(new Set(seen).size).toBe(6);
      expect([...seen].sort()).toEqual([...created].sort());
    });

    it('a cursor never leaks another tenant requests', async () => {
      const mine = await seed({ leaseId: lease1 });
      const theirs = await seed({ leaseId: lease2, unitId: unit2, createdBy: tenant2.userId });
      const res = await list(`?cursor=${theirs}`, tenant1);
      expect(res.status).toBe(200);
      expect(ids(res)).not.toContain(theirs);
      expect(ids(await list('', tenant1))).toEqual([mine]);
    });

    it('#38: 60 closed + 1 open: the open one is on page 1 of active=true, the newest closed is first for status=closed', async () => {
      const at = (d: number) => new Date(T0.getTime() - d * DAY);
      const closed: string[] = [];
      for (let i = 0; i < 60; i++) {
        // created and closed oldest-first, so the last one inserted is the most recently closed
        closed.push(
          await seed({
            status: 'closed',
            priority: i % 2 === 0 ? 'urgent' : 'low',
            createdAt: at(200 - i),
            closedAt: at(100 - i),
            assignedTo: careB1.membershipId,
          }),
        );
      }
      const open = await seed({ status: 'assigned', createdAt: at(1), assignedTo: careB1.membershipId });

      for (const a of [landlord, careB1, tenant1]) {
        expect(ids(await list('?active=true&limit=50', a))).toEqual([open]);
      }
      expect(ids(await list('?active=true&assignedToMe=true&limit=50', careB1))).toEqual([open]);

      const firstClosed = await list('?status=closed&limit=5');
      expect(ids(firstClosed)).toEqual(closed.slice(-5).reverse());

      // tenants get newest first even without a status filter: the open request leads page 1
      const tenantPage = await list('?limit=5', tenant1);
      expect(ids(tenantPage)[0]).toBe(open);
      expect(ids(tenantPage).slice(1)).toEqual(closed.slice(-4).reverse());
    });

    it('#38: the closed and tenant orders keep a stable cursor across equal timestamps', async () => {
      const same = new Date(T0.getTime() - 2 * DAY);
      for (let i = 0; i < 5; i++) await seed({ status: 'closed', closedAt: same, createdAt: same });
      await seed({ status: 'closed', closedAt: new Date(T0.getTime() - DAY) });
      await seed({ status: 'open', createdAt: new Date(T0.getTime() - 3 * DAY) });

      for (const [query, a] of [
        ['?status=closed', landlord],
        ['', tenant1],
      ] as const) {
        const full = ids(await list(`${query}${query ? '&' : '?'}limit=100`, a));
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let guard = 0; guard < 10; guard++) {
          const sep = query ? '&' : '?';
          const res = await list(`${query}${sep}limit=2${cursor ? `&cursor=${cursor}` : ''}`, a);
          expect(res.status).toBe(200);
          seen.push(...ids(res));
          cursor = res.body.page.nextCursor;
          if (cursor === null) break;
        }
        expect(seen).toEqual(full);
        expect(new Set(seen).size).toBe(full.length);
      }
    });

    it('needs a session: 401', async () => {
      expect((await list('', landlord)).status).toBe(200);
      expect((await request(ctx.app).get('/api/maintenance')).status).toBe(401);
    });
  });

  // ── detail ─────────────────────────────────────────────────────────────────────────────────────
  describe('GET /maintenance/:id', () => {
    it('returns the request, its events oldest first and allowedActions', async () => {
      const id = await seed({ status: 'assigned' });
      await q(
        `insert into maintenance_events (org_id, request_id, actor_id, kind, body, created_at) values
           ($1,$2,$3,'comment','third',$4),
           ($1,$2,$3,'comment','second',$5)`,
        [org.id, id, tenant1.userId, new Date(T0.getTime() - 1 * DAY), new Date(T0.getTime() - 2 * DAY)],
      );
      const res = await detail(id, tenant1);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ id, status: 'assigned', leaseId: lease1, buildingName: 'Alpha' });
      expect(
        res.body.data.events.map((e: { kind: string; body: string | null }) => e.body ?? e.kind),
      ).toEqual(['created', 'second', 'third']);
      expect(res.body.data.events[0].actor).toMatchObject({ id: tenant1.userId });
    });

    it('not visible is 404 NOT_FOUND: other tenant, caretaker of another building, other org', async () => {
      const id = await seed({ leaseId: lease1 });
      await expectHidden(id, tenant2);
      await expectHidden(id, careB2);
      const other = await makeOrg();
      await expectHidden(id, await landlordOf(ctx, other));
    });

    it('an unknown id is 404 NOT_FOUND and a malformed id is 400', async () => {
      const id = await seed();
      expect((await detail(id)).status).toBe(200);
      const res = await detail(MISSING);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
      expect((await detail('not-a-uuid')).status).toBe(400);
    });

    const resolvedRecently = { status: 'resolved' as const, resolvedAt: new Date(T0.getTime() - 1 * DAY) };
    it.each([
      ['landlord', 'open', {}, ['assign', 'comment']],
      ['landlord', 'assigned', {}, ['assign', 'start', 'comment']],
      ['landlord', 'in_progress', {}, ['assign', 'resolve', 'comment']],
      ['landlord', 'resolved', resolvedRecently, ['close', 'comment']],
      ['landlord', 'closed', {}, []],
      ['caretaker', 'assigned', {}, ['assign', 'start', 'comment']],
      ['caretaker', 'in_progress', {}, ['assign', 'resolve', 'comment']],
      ['tenant', 'open', {}, ['comment']],
      ['tenant', 'assigned', {}, ['comment']],
      ['tenant', 'in_progress', {}, ['comment']],
      ['tenant', 'resolved', resolvedRecently, ['close', 'reopen', 'comment']],
      ['tenant', 'closed', {}, []],
    ] as const)('allowedActions for %s on a %s request', async (role, status, extra, expected) => {
      clock.set(T0);
      const id = await seed({ status, ...(extra as Partial<Seed>) });
      const res = await detail(id, who(role));
      expect(res.status).toBe(200);
      expect(res.body.data.allowedActions).toEqual(expected);
    });

    it('a tenant gets no reopen after the 7 day window, and canReopenUntil is resolvedAt + 7 days', async () => {
      const resolvedAt = new Date(T0.getTime() - 8 * DAY);
      clock.set(T0);
      const id = await seed({ status: 'resolved', resolvedAt });
      const res = await detail(id, tenant1);
      expect(res.status).toBe(200);
      expect(res.body.data.allowedActions).toEqual(['close', 'comment']);
      expect(new Date(res.body.data.canReopenUntil).getTime()).toBe(resolvedAt.getTime() + 7 * DAY);
    });
  });

  // ── assign ─────────────────────────────────────────────────────────────────────────────────────
  describe('POST /maintenance/:id/assign', () => {
    it('landlord assigns a caretaker of the building: open -> assigned, assigned event, outbox maintenance.updated', async () => {
      const id = await seed();
      const res = await assign(id, careB1.membershipId);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ id, status: 'assigned' });
      expect(res.body.data.assignee.membershipId).toBe(careB1.membershipId);
      expect(await row(id)).toMatchObject({ status: 'assigned', assigned_to: careB1.membershipId });
      const evs = await events(id);
      expect(evs.map((e) => e.kind)).toEqual(['created', 'assigned']);
      expect(evs[1]).toMatchObject({ actor_id: landlord.userId });
      const ob = await outbox('maintenance.updated');
      expect(ob).toHaveLength(1);
      expect(ob[0]!.payload).toMatchObject({ requestId: id });
    });

    it('a caretaker of the building can assign a colleague', async () => {
      const id = await seed();
      const res = await assign(id, careB1b.membershipId, careB1);
      expect(res.status).toBe(200);
      expect((await row(id)).assigned_to).toBe(careB1b.membershipId);
    });

    it('reassigning keeps the status (assigned and in_progress)', async () => {
      const a = await seed({ status: 'assigned', assignedTo: careB1.membershipId });
      const p = await seed({ status: 'in_progress', assignedTo: careB1.membershipId });
      expect((await assign(a, careB1b.membershipId)).status).toBe(200);
      expect((await assign(p, careB1b.membershipId)).status).toBe(200);
      expect(await row(a)).toMatchObject({ status: 'assigned', assigned_to: careB1b.membershipId });
      expect(await row(p)).toMatchObject({ status: 'in_progress', assigned_to: careB1b.membershipId });
    });

    it('only caretakers of that building: other building, tenant, landlord and unknown memberships are rejected', async () => {
      const id = await seed();
      expect((await assign(id, careB1.membershipId)).status).toBe(200); // legitimate assignment works
      await q(`update maintenance_requests set status='open', assigned_to=null where id=$1`, [id]);
      for (const m of [careB2.membershipId, tenant2.membershipId, landlord.membershipId, MISSING]) {
        const res = await assign(id, m);
        expect([400, 404]).toContain(res.status);
        expect([ErrorCode.VALIDATION_FAILED, ErrorCode.NOT_FOUND]).toContain(res.body.error.code);
      }
      expect(await row(id)).toMatchObject({ status: 'open', assigned_to: null });
    });

    it('a removed caretaker membership cannot be assigned', async () => {
      const id = await seed();
      expect((await assign(id, careB1.membershipId)).status).toBe(200);
      await q(`update maintenance_requests set status='open', assigned_to=null where id=$1`, [id]);
      await q(`update memberships set status='removed', removed_at=now() where id=$1`, [
        careB1b.membershipId,
      ]);
      const res = await assign(id, careB1b.membershipId);
      expect([400, 404]).toContain(res.status);
      expect((await row(id)).assigned_to).toBeNull();
    });

    it('resolved and closed requests cannot be assigned: 409 INVALID_TRANSITION', async () => {
      const r = await seed({ status: 'resolved', resolvedAt: T0 });
      const c = await seed({ status: 'closed' });
      for (const id of [r, c]) {
        const res = await assign(id, careB1b.membershipId);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
      }
    });

    it('a tenant cannot assign: 403', async () => {
      const ok = await seed();
      expect((await assign(ok, careB1.membershipId)).status).toBe(200);
      const id = await seed();
      const res = await assign(id, careB1.membershipId, tenant1);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      expect((await row(id)).status).toBe('open');
    });

    it('a caretaker of another building gets 404', async () => {
      const ok = await seed();
      expect((await assign(ok, careB1.membershipId)).status).toBe(200);
      const id = await seed();
      const res = await assign(id, careB1.membershipId, careB2);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
    });
  });

  // ── status ─────────────────────────────────────────────────────────────────────────────────────
  describe('POST /maintenance/:id/status', () => {
    it('staff walk assigned -> in_progress -> resolved -> closed, stamping resolvedAt and closedAt', async () => {
      clock.set(T0);
      const id = await seed({ status: 'assigned' });
      let res = await move(id, 'in_progress', careB1, 'On my way');
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('in_progress');
      clock.set(new Date(T0.getTime() + 2 * 60 * 60_000));
      res = await move(id, 'resolved', careB1);
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('resolved');
      expect(new Date(res.body.data.resolvedAt).getTime()).toBe(clock.now().getTime());
      expect(new Date(res.body.data.canReopenUntil).getTime()).toBe(clock.now().getTime() + 7 * DAY);
      clock.set(new Date(T0.getTime() + 3 * 60 * 60_000));
      res = await move(id, 'closed', landlord);
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('closed');
      expect(new Date(res.body.data.closedAt).getTime()).toBe(clock.now().getTime());

      const evs = (await events(id)).filter((e) => e.kind === 'status');
      expect(evs.map((e) => [e.from_status, e.to_status])).toEqual([
        ['assigned', 'in_progress'],
        ['in_progress', 'resolved'],
        ['resolved', 'closed'],
      ]);
      expect(evs[0]!.body).toBe('On my way');
      expect(await outbox('maintenance.updated')).toHaveLength(3);
    });

    it('tenant can close a resolved request, and (within 7 days) reopen it', async () => {
      clock.set(T0);
      const toClose = await seed({ status: 'resolved', resolvedAt: T0 });
      const toReopen = await seed({ status: 'resolved', resolvedAt: T0 });
      expect((await move(toClose, 'closed', tenant1)).status).toBe(200);
      expect((await row(toClose)).status).toBe('closed');
      expect((await row(toClose)).closed_at).not.toBeNull();

      clock.set(new Date(T0.getTime() + 6 * DAY));
      const res = await move(toReopen, 'open', tenant1, 'Still dripping');
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ status: 'open', reopenCount: 1, resolvedAt: null });
      expect(await row(toReopen)).toMatchObject({ status: 'open', reopen_count: 1, resolved_at: null });
      const last = (await events(toReopen)).filter((e) => e.kind === 'status').pop()!;
      expect(last).toMatchObject({ from_status: 'resolved', to_status: 'open', body: 'Still dripping' });
    });

    it('reopening twice increments reopenCount each time', async () => {
      clock.set(T0);
      const id = await seed({ status: 'resolved', resolvedAt: T0 });
      expect((await move(id, 'open', tenant1)).status).toBe(200);
      expect((await assign(id, careB1.membershipId)).status).toBe(200);
      expect((await move(id, 'in_progress', careB1)).status).toBe(200);
      expect((await move(id, 'resolved', careB1)).status).toBe(200);
      expect((await move(id, 'open', tenant1)).status).toBe(200);
      expect((await row(id)).reopen_count).toBe(2);
    });

    it('reopen at exactly 7 days or later is 409 INVALID_TRANSITION, closing is still allowed', async () => {
      clock.set(T0);
      const exact = await seed({ status: 'resolved', resolvedAt: T0 });
      const late = await seed({ status: 'resolved', resolvedAt: T0 });
      const fresh = await seed({ status: 'resolved', resolvedAt: new Date(T0.getTime() + 1 * DAY) });
      clock.set(new Date(T0.getTime() + 7 * DAY));
      expect((await move(fresh, 'open', tenant1)).status).toBe(200); // resolved 6 days ago
      const r1 = await move(exact, 'open', tenant1);
      expect(r1.status).toBe(409);
      expect(r1.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
      clock.set(new Date(T0.getTime() + 8 * DAY));
      const r2 = await move(late, 'open', tenant1);
      expect(r2.status).toBe(409);
      expect(r2.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
      expect((await row(late)).status).toBe('resolved');
      expect((await move(late, 'closed', tenant1)).status).toBe(200);
    });

    // every (actor, from, to) the state machine refuses
    const invalid: [string, Status, string][] = [
      ['caretaker', 'open', 'in_progress'],
      ['caretaker', 'open', 'resolved'],
      ['caretaker', 'open', 'closed'],
      ['caretaker', 'assigned', 'resolved'],
      ['caretaker', 'assigned', 'closed'],
      ['caretaker', 'in_progress', 'closed'],
      ['caretaker', 'in_progress', 'open'],
      ['caretaker', 'resolved', 'in_progress'],
      ['caretaker', 'resolved', 'open'],
      ['landlord', 'open', 'in_progress'],
      ['landlord', 'in_progress', 'closed'],
      ['landlord', 'resolved', 'open'],
      ['landlord', 'closed', 'open'],
      ['landlord', 'closed', 'in_progress'],
      ['tenant', 'open', 'in_progress'],
      ['tenant', 'assigned', 'in_progress'],
      ['tenant', 'in_progress', 'resolved'],
      ['tenant', 'in_progress', 'closed'],
      ['tenant', 'in_progress', 'open'],
      ['tenant', 'resolved', 'in_progress'],
      ['tenant', 'closed', 'open'],
    ];
    it.each(invalid)(
      '%s cannot move %s -> %s: 409 INVALID_TRANSITION, nothing changes',
      async (role, from, to) => {
        clock.set(T0);
        const id = await seed({ status: from });
        const before = await row(id);
        const res = await move(id, to, who(role));
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
        expect(await row(id)).toEqual(before);
        expect(await outbox('maintenance.updated')).toHaveLength(0);
      },
    );

    it('`assigned` is not a valid target (use /assign): 400', async () => {
      const id = await seed();
      expect((await assign(id, careB1.membershipId)).status).toBe(200);
      const res = await move(id, 'assigned', landlord);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('another tenant and a caretaker of another building get 404', async () => {
      clock.set(T0);
      const ok = await seed({ status: 'resolved', resolvedAt: T0 });
      expect((await move(ok, 'closed', landlord)).status).toBe(200);
      const id = await seed({ status: 'resolved', resolvedAt: T0 });
      for (const a of [tenant2, careB2]) {
        const res = await move(id, 'closed', a);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
      }
      expect((await row(id)).status).toBe('resolved');
    });

    it('two concurrent moves of the same request: exactly one wins, the other is 409', async () => {
      clock.set(T0);
      const id = await seed({ status: 'assigned' });
      const [a, b] = await Promise.all([move(id, 'in_progress', careB1), move(id, 'in_progress', landlord)]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
      expect((await events(id)).filter((e) => e.kind === 'status')).toHaveLength(1);
      expect(await outbox('maintenance.updated')).toHaveLength(1);
    });
  });

  // ── comments ───────────────────────────────────────────────────────────────────────────────────
  describe('POST /maintenance/:id/comments', () => {
    it.each([
      ['landlord', 'open'],
      ['caretaker', 'assigned'],
      ['tenant', 'in_progress'],
      ['tenant', 'resolved'],
    ] as const)(
      '%s can comment on a %s request: 201, comment event, outbox maintenance.updated',
      async (role, status) => {
        const id = await seed({ status });
        const actor = who(role);
        const res = await comment(id, actor, { body: 'Please check today' });
        expect(res.status).toBe(201);
        expect(res.body.data).toMatchObject({ kind: 'comment', body: 'Please check today' });
        expect(res.body.data.actor.id).toBe(actor.userId);
        const evs = await events(id);
        expect(evs.at(-1)).toMatchObject({
          kind: 'comment',
          body: 'Please check today',
          actor_id: actor.userId,
        });
        expect(await outbox('maintenance.updated')).toHaveLength(1);
        expect((await row(id)).status).toBe(status); // a comment never changes the status
      },
    );

    it('a comment can carry one own maintenance_photo file; a foreign or wrong-kind file is rejected', async () => {
      const id = await seed({ status: 'assigned' });
      const good = await photo(tenant1.userId);
      const res = await comment(id, tenant1, { fileId: good });
      expect(res.status).toBe(201);
      expect(res.body.data.fileId).toBe(good);
      for (const f of [await photo(tenant2.userId), await photo(tenant1.userId, 'document')]) {
        const bad = await comment(id, tenant1, { fileId: f });
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      }
    });

    it('closed requests accept no comments: 409 INVALID_TRANSITION for every party', async () => {
      const id = await seed({ status: 'closed' });
      expect((await detail(id)).status).toBe(200);
      for (const a of [landlord, careB1, tenant1]) {
        const res = await comment(id, a);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe(ErrorCode.INVALID_TRANSITION);
      }
      expect((await events(id)).filter((e) => e.kind === 'comment')).toHaveLength(0);
    });

    it('an empty body is 400 VALIDATION_FAILED', async () => {
      const id = await seed();
      expect((await comment(id, landlord)).status).toBe(201);
      const res = await comment(id, landlord, { body: '   ' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('a caretaker of another building and other tenants get 404', async () => {
      const id = await seed();
      expect((await comment(id, landlord)).status).toBe(201);
      for (const a of [careB2, tenant2]) {
        const res = await comment(id, a);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
      }
      expect((await events(id)).filter((e) => e.kind === 'comment')).toHaveLength(1);
    });
  });

  // ── cross-org and delete ───────────────────────────────────────────────────────────────────────
  describe('isolation and permissions', () => {
    it('org B staff cannot see or act on an org A request: 404 everywhere, nothing changes', async () => {
      const id = await seed({ status: 'assigned' });
      expect((await detail(id)).status).toBe(200);
      const other = await makeOrg();
      const ob = await makeBuilding(other.id);
      const bLandlord = await landlordOf(ctx, other);
      const bCare = await actorIn(ctx, other.id, 'caretaker', { buildingIds: [ob] });
      for (const a of [bLandlord, bCare]) {
        const responses = [
          await detail(id, a),
          await assign(id, careB1b.membershipId, a),
          await move(id, 'in_progress', a),
          await comment(id, a),
        ];
        for (const res of responses) {
          expect(res.status).toBe(404);
          expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
        }
      }
      expect(await row(id)).toMatchObject({ status: 'assigned', assigned_to: careB1.membershipId });
      expect(await events(id)).toHaveLength(1);
    });

    it('a tenant of org B cannot raise a request on an org A lease: 404', async () => {
      const other = await makeOrg();
      const bTenant = await actorIn(ctx, other.id, 'tenant');
      expect((await create()).status).toBe(201);
      const res = await create({ leaseId: lease1 }, bTenant);
      expect(res.status).toBe(404);
      expect(await count('maintenance_requests')).toBe(1);
    });

    it('there is no delete route: caretaker and landlord DELETE get 404 and the row stays', async () => {
      const id = await seed();
      expect((await detail(id)).status).toBe(200);
      for (const a of [careB1, landlord]) {
        expect((await a.agent.delete(`/api/maintenance/${id}`)).status).toBe(404);
      }
      expect(await count('maintenance_requests')).toBe(1);
    });
  });

  // ── review fixes ───────────────────────────────────────────────────────────────────────────────
  describe('review fixes: active filter, reopen clears assignee, and photo signed URL scoping', () => {
    it('active=true excludes closed requests, and status wins over active', async () => {
      const openId = await seed({ status: 'open' });
      const assignedId = await seed({ status: 'assigned' });
      const progId = await seed({ status: 'in_progress' });
      const resolvedId = await seed({ status: 'resolved', resolvedAt: T0 });
      const closedId = await seed({ status: 'closed' });

      const activeRes = await list('?active=true');
      expect(activeRes.status).toBe(200);
      expect(ids(activeRes).sort()).toEqual([openId, assignedId, progId, resolvedId].sort());

      const closedWins = await list('?active=true&status=closed');
      expect(closedWins.status).toBe(200);
      expect(ids(closedWins)).toEqual([closedId]);

      const openWins = await list('?active=true&status=open');
      expect(openWins.status).toBe(200);
      expect(ids(openWins)).toEqual([openId]);
    });

    it('reopening clears assignee so previously assigned caretaker can re-assign themselves', async () => {
      clock.set(T0);
      const id = await seed({ status: 'resolved', resolvedAt: T0, assignedTo: careB1.membershipId });

      const reopened = await move(id, 'open', tenant1, 'Issue came back');
      expect(reopened.status).toBe(200);
      expect(reopened.body.data).toMatchObject({ status: 'open', assignee: null, reopenCount: 1 });
      expect(await row(id)).toMatchObject({ status: 'open', assigned_to: null, reopen_count: 1 });

      const selfAssigned = await assign(id, careB1.membershipId, careB1);
      expect(selfAssigned.status).toBe(200);
      expect(selfAssigned.body.data).toMatchObject({
        status: 'assigned',
        assignee: { membershipId: careB1.membershipId },
      });
    });

    it('GET /files/:id/url scopes maintenance_photo to lease tenants and building caretakers', async () => {
      const coTenant = await actorIn(ctx, org.id, 'tenant');
      await q(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,false)`,
        [org.id, lease1, coTenant.membershipId],
      );
      const otherOrg = await makeOrg();
      const otherOrgTenant = await actorIn(ctx, otherOrg.id, 'tenant');

      const fileId = await photo(tenant1.userId);
      const created = await create({ photoFileIds: [fileId] }, tenant1);
      expect(created.status).toBe(201);

      const coTenantUrl = await coTenant.agent.get(`/api/files/${fileId}/url`);
      expect(coTenantUrl.status).toBe(200);
      expect(typeof coTenantUrl.body.data.url).toBe('string');

      const sameBldgOtherTenant = await tenant2.agent.get(`/api/files/${fileId}/url`);
      expect(sameBldgOtherTenant.status).toBe(404);
      expect(sameBldgOtherTenant.body.error.code).toBe(ErrorCode.NOT_FOUND);

      const foreignOrgTenant = await otherOrgTenant.agent.get(`/api/files/${fileId}/url`);
      expect(foreignOrgTenant.status).toBe(404);
      expect(foreignOrgTenant.body.error.code).toBe(ErrorCode.NOT_FOUND);

      const otherBldgCaretaker = await careB2.agent.get(`/api/files/${fileId}/url`);
      expect(otherBldgCaretaker.status).toBe(404);
      expect(otherBldgCaretaker.body.error.code).toBe(ErrorCode.NOT_FOUND);

      const assignedCaretaker = await careB1.agent.get(`/api/files/${fileId}/url`);
      expect(assignedCaretaker.status).toBe(200);
      expect(typeof assignedCaretaker.body.data.url).toBe('string');
    });
  });
});
