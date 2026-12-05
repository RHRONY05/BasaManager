import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';

/**
 * Interface (V13 brief + 04-API.md). Success bodies are enveloped:
 *  GET    /notices?buildingId=  -> 200 { data: Notice[], page: { nextCursor } }  (active only, pinned first, then newest)
 *  POST   /notices              -> 201 { data: Notice }   body { buildingId, title(3..120), body(1..5000), pinned?, expiresAt? (future) }
 *  PATCH  /notices/:id          -> 200 { data: Notice }   partial of title/body/pinned/expiresAt
 *  DELETE /notices/:id          -> 200 or 204             soft delete (deleted_at); LANDLORD ONLY (lead decision, 01 wins over 04)
 *  Notice = { id, buildingId, buildingName, title, body, pinned, expiresAt|null, createdBy{id,fullName}, createdAt, updatedAt }
 * Decisions where the docs are silent (the implementer must match these):
 *  - a list filtered by a buildingId the caller cannot see is 200 with an empty list (not 404)
 *  - DELETE by a caretaker assigned to the building is 403; by an unassigned caretaker or another org is 404
 *  - outbox: exactly one row type 'notice.posted' per created notice, payload.noticeId = notice id, written in the same tx
 */
const MISSING = '00000000-0000-4000-8000-000000000000';
const DAY = 86_400_000;
const iso = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString();

describe('V13: notices (N5)', () => {
  let ctx: TestCtx;
  let org: Org;
  let bA: string;
  let bB: string;
  let bC: string;
  let landlord: Actor;
  let caretakerA: Actor;
  let caretakerB: Actor;
  let tenantA: Actor;
  let tenantEnded: Actor;
  let outsider: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());

  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    bA = await makeBuilding(org.id, { name: 'Building A' });
    bB = await makeBuilding(org.id, { name: 'Building B' });
    bC = await makeBuilding(org.id, { name: 'Building C' });
    landlord = await landlordOf(ctx, org);
    caretakerA = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bA] });
    caretakerB = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bB] });
    tenantA = await actorIn(ctx, org.id, 'tenant');
    tenantEnded = await actorIn(ctx, org.id, 'tenant');
    const live = await makeLease(org.id, await makeUnit(org.id, bA), org.landlordUserId);
    const ended = await makeLease(org.id, await makeUnit(org.id, bC), org.landlordUserId, {
      status: 'ended',
    });
    for (const [l, t] of [
      [live, tenantA],
      [ended, tenantEnded],
    ] as const) {
      await q(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
        [org.id, l, t.membershipId],
      );
    }
    const other = await makeOrg();
    outsider = await landlordOf(ctx, other);
  });

  async function notice(
    buildingId: string,
    o: {
      title?: string;
      pinned?: boolean;
      expiresAt?: string | null;
      deletedAt?: string | null;
      createdAt?: string;
    } = {},
  ): Promise<string> {
    const rows = await q<{ id: string }>(
      `insert into notices (org_id, building_id, title, body, pinned, expires_at, created_by, deleted_at, created_at)
       values ($1,$2,$3,'Body text',$4,$5,$6,$7,$8) returning id`,
      [
        org.id,
        buildingId,
        o.title ?? 'Water cut',
        o.pinned ?? false,
        o.expiresAt ?? null,
        org.landlordUserId,
        o.deletedAt ?? null,
        o.createdAt ?? new Date().toISOString(),
      ],
    );
    return rows[0]!.id;
  }
  const titles = (res: { body: { data: { title: string }[] } }): string[] =>
    res.body.data.map((n) => n.title);
  const create = (a: Actor, o: Record<string, unknown> = {}) =>
    a.agent
      .post('/api/notices')
      .send({ buildingId: bA, title: 'Lift service', body: 'Lift is down Friday.', ...o });

  describe('GET /notices', () => {
    it('landlord sees every building; caretaker only assigned buildings; tenant only buildings of own live leases', async () => {
      await notice(bA, { title: 'in A' });
      await notice(bB, { title: 'in B' });
      await notice(bC, { title: 'in C' });
      expect(titles(await landlord.agent.get('/api/notices')).sort()).toEqual(['in A', 'in B', 'in C']);
      expect(titles(await caretakerA.agent.get('/api/notices'))).toEqual(['in A']);
      expect(titles(await caretakerB.agent.get('/api/notices'))).toEqual(['in B']);
      expect(titles(await tenantA.agent.get('/api/notices'))).toEqual(['in A']);
      // tenant whose only lease has ended sees nothing
      expect((await tenantEnded.agent.get('/api/notices')).body.data).toEqual([]);
    });

    it('returns the documented shape', async () => {
      const id = await notice(bA, { title: 'Shape', pinned: true });
      const res = await landlord.agent.get('/api/notices');
      expect(res.status).toBe(200);
      expect(res.body.page).toEqual({ nextCursor: null });
      expect(res.body.data[0]).toMatchObject({
        id,
        buildingId: bA,
        buildingName: 'Building A',
        title: 'Shape',
        body: 'Body text',
        pinned: true,
        expiresAt: null,
        createdBy: { id: org.landlordUserId, fullName: 'Landlord' },
      });
      expect(typeof res.body.data[0].createdAt).toBe('string');
      expect(typeof res.body.data[0].updatedAt).toBe('string');
    });

    it('filters by buildingId; a building the caller cannot see gives an empty list', async () => {
      await notice(bA, { title: 'in A' });
      await notice(bB, { title: 'in B' });
      expect(titles(await landlord.agent.get(`/api/notices?buildingId=${bB}`))).toEqual(['in B']);
      const hidden = await caretakerA.agent.get(`/api/notices?buildingId=${bB}`);
      expect(hidden.status).toBe(200);
      expect(hidden.body.data).toEqual([]);
      expect((await tenantA.agent.get(`/api/notices?buildingId=${bB}`)).body.data).toEqual([]);
    });

    it('hides expired and soft-deleted notices (by clock), shows future-expiry ones', async () => {
      await notice(bA, { title: 'live' });
      await notice(bA, { title: 'future', expiresAt: iso(DAY) });
      await notice(bA, { title: 'expired', expiresAt: iso(-DAY) });
      await notice(bA, { title: 'deleted', deletedAt: iso(-1000) });
      expect(titles(await landlord.agent.get('/api/notices')).sort()).toEqual(['future', 'live']);
    });

    it('orders pinned first, then newest first', async () => {
      await notice(bA, { title: 'old pinned', pinned: true, createdAt: iso(-3 * DAY) });
      await notice(bA, { title: 'new pinned', pinned: true, createdAt: iso(-1 * DAY) });
      await notice(bA, { title: 'oldest', createdAt: iso(-5 * DAY) });
      await notice(bA, { title: 'newest', createdAt: iso(-1000) });
      expect(titles(await landlord.agent.get('/api/notices'))).toEqual([
        'new pinned',
        'old pinned',
        'newest',
        'oldest',
      ]);
    });

    it("another org's landlord sees nothing; 401 without a session", async () => {
      await notice(bA);
      expect((await outsider.agent.get('/api/notices')).body.data).toEqual([]);
      const anon = await request(ctx.app).get('/api/notices');
      expect(anon.status).toBe(401);
    });
  });

  describe('POST /notices', () => {
    it('landlord creates: 201, row stored, one notice.posted outbox row with the notice id', async () => {
      const res = await create(landlord, { pinned: true, expiresAt: iso(7 * DAY) });
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        buildingId: bA,
        buildingName: 'Building A',
        title: 'Lift service',
        pinned: true,
        createdBy: { id: landlord.userId },
      });
      const id = res.body.data.id as string;
      const rows = await q<{ org_id: string; building_id: string; deleted_at: Date | null }>(
        `select org_id, building_id, deleted_at from notices where id=$1`,
        [id],
      );
      expect(rows).toEqual([{ org_id: org.id, building_id: bA, deleted_at: null }]);
      const out = await q<{ org_id: string; payload: { noticeId?: string } }>(
        `select org_id, payload from outbox where type='notice.posted'`,
      );
      expect(out).toHaveLength(1);
      expect(out[0]!.org_id).toBe(org.id);
      expect(out[0]!.payload.noticeId).toBe(id);
    });

    it('defaults: pinned false, expiresAt null', async () => {
      const res = await create(landlord);
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ pinned: false, expiresAt: null });
    });

    it('caretaker assigned to the building can post', async () => {
      const res = await create(caretakerA);
      expect(res.status).toBe(201);
      expect(res.body.data.createdBy.id).toBe(caretakerA.userId);
      expect(await q(`select 1 from outbox where type='notice.posted'`)).toHaveLength(1);
    });

    it('caretaker of another building gets 404 and nothing is stored or queued', async () => {
      expect((await create(landlord)).status).toBe(201); // control: the route exists and works
      await q(`delete from notices`);
      await q(`delete from outbox`);
      const res = await create(caretakerB);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
      expect(await q(`select 1 from notices`)).toHaveLength(0);
      expect(await q(`select 1 from outbox`)).toHaveLength(0);
    });

    it('tenant gets 403', async () => {
      const res = await create(tenantA);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
      expect(await q(`select 1 from notices`)).toHaveLength(0);
    });

    it("another org's landlord cannot post to this building (404)", async () => {
      expect((await create(landlord)).status).toBe(201); // control
      await q(`delete from notices`);
      expect((await create(outsider)).status).toBe(404);
      expect(await q(`select 1 from notices`)).toHaveLength(0);
    });

    it('validation: past expiresAt, short title, empty body, over-long title, unknown building', async () => {
      const past = await create(landlord, { expiresAt: iso(-1000) });
      expect(past.status).toBe(400);
      expect(past.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      expect(past.body.error.details.map((d: { path: string }) => d.path)).toContain('expiresAt');
      for (const bad of [
        { title: 'ab' },
        { body: '' },
        { title: 'x'.repeat(121) },
        { body: 'x'.repeat(5001) },
      ]) {
        const r = await create(landlord, bad);
        expect(r.status).toBe(400);
        expect(r.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      }
      expect((await create(landlord, { buildingId: MISSING })).status).toBe(404);
      expect(await q(`select 1 from notices`)).toHaveLength(0);
    });
  });

  describe('PATCH /notices/:id', () => {
    it('landlord and assigned caretaker can edit; fields change, others stay', async () => {
      const id = await notice(bA, { title: 'Old title' });
      const r1 = await landlord.agent.patch(`/api/notices/${id}`).send({ title: 'New title', pinned: true });
      expect(r1.status).toBe(200);
      expect(r1.body.data).toMatchObject({ id, title: 'New title', pinned: true, body: 'Body text' });
      const r2 = await caretakerA.agent.patch(`/api/notices/${id}`).send({ body: 'Edited body' });
      expect(r2.status).toBe(200);
      expect(r2.body.data).toMatchObject({ title: 'New title', body: 'Edited body' });
      const r3 = await landlord.agent.patch(`/api/notices/${id}`).send({ expiresAt: iso(2 * DAY) });
      expect(r3.status).toBe(200);
      expect(r3.body.data.expiresAt).not.toBeNull();
      const r4 = await landlord.agent.patch(`/api/notices/${id}`).send({ expiresAt: null });
      expect(r4.status).toBe(200);
      expect(r4.body.data.expiresAt).toBeNull();
    });

    it('caretaker of another building 404; tenant 403; other org 404; missing 404', async () => {
      const id = await notice(bA);
      expect((await caretakerB.agent.patch(`/api/notices/${id}`).send({ title: 'Hacked' })).status).toBe(404);
      expect((await tenantA.agent.patch(`/api/notices/${id}`).send({ title: 'Hacked' })).status).toBe(403);
      expect((await outsider.agent.patch(`/api/notices/${id}`).send({ title: 'Hacked' })).status).toBe(404);
      expect((await landlord.agent.patch(`/api/notices/${MISSING}`).send({ title: 'Nope!' })).status).toBe(
        404,
      );
      expect((await q<{ title: string }>(`select title from notices where id=$1`, [id]))[0]!.title).toBe(
        'Water cut',
      );
    });

    it('validation: past expiresAt, short title -> 400 VALIDATION_FAILED; deleted notice -> 404', async () => {
      const id = await notice(bA);
      for (const bad of [{ expiresAt: iso(-1000) }, { title: 'ab' }]) {
        const r = await landlord.agent.patch(`/api/notices/${id}`).send(bad);
        expect(r.status).toBe(400);
        expect(r.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      }
      const gone = await notice(bA, { deletedAt: iso(-1000) });
      expect((await landlord.agent.patch(`/api/notices/${gone}`).send({ title: 'Back!' })).status).toBe(404);
    });
  });

  describe('DELETE /notices/:id (landlord only)', () => {
    it('landlord soft-deletes: row kept with deleted_at, gone from the list, second delete 404', async () => {
      const id = await notice(bA);
      const res = await landlord.agent.delete(`/api/notices/${id}`);
      expect([200, 204]).toContain(res.status);
      const row = (
        await q<{ deleted_at: Date | null }>(`select deleted_at from notices where id=$1`, [id])
      )[0];
      expect(row?.deleted_at).not.toBeNull();
      expect((await landlord.agent.get('/api/notices')).body.data).toEqual([]);
      expect((await landlord.agent.delete(`/api/notices/${id}`)).status).toBe(404);
    });

    it('assigned caretaker -> 403 (01: caretakers cannot delete anything); unassigned caretaker 404; tenant 403; other org 404', async () => {
      const id = await notice(bA);
      const c = await caretakerA.agent.delete(`/api/notices/${id}`);
      expect(c.status).toBe(403);
      expect(c.body.error.code).toBe(ErrorCode.FORBIDDEN);
      expect((await caretakerB.agent.delete(`/api/notices/${id}`)).status).toBe(404);
      expect((await tenantA.agent.delete(`/api/notices/${id}`)).status).toBe(403);
      expect((await outsider.agent.delete(`/api/notices/${id}`)).status).toBe(404);
      expect(
        (await q<{ deleted_at: Date | null }>(`select deleted_at from notices where id=$1`, [id]))[0]!
          .deleted_at,
      ).toBeNull();
    });
  });
});
