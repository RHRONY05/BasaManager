import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeUnit, makeLease } from '../helpers/factories';
import { buildTestApp, resetAll, newAgent, type TestCtx } from '../helpers/auth';
import { landlordOf, actorIn } from '../helpers/roles';
import { clock } from '../../src/lib/clock';
import { makeWorld, tenantOn, TODAY_ISO, MOVE_OUT, MISSING, type MoveOutWorld } from './fixture';

/**
 * V15 interface (04-API "Leases", defined by the test-designer):
 *  POST /api/leases/:id/notice  body { moveOutDate: 'YYYY-MM-DD' }  (landlord, or a tenant on that lease)
 *    -> 200 { data: { id, status: 'notice', noticeDate: 'YYYY-MM-DD' (today, Asia/Dhaka), moveOutDate } }
 *    Stored: leases.status = 'notice', notice_date = today, end_date = the planned moveOutDate.
 *    409 CONFLICT unless the lease is `active`. 400 VALIDATION_FAILED for a malformed date or one before today
 *    or before the lease start_date.
 */
describe('V15 T3: give notice (POST /leases/:id/notice)', () => {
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

  const notice = (
    a: { agent: { post: (u: string) => request.Test } },
    id: string,
    moveOutDate: unknown = MOVE_OUT,
  ) => a.agent.post(`/api/leases/${id}/notice`).send({ moveOutDate });

  const row = async (id = w.leaseId) =>
    (
      await q<{ status: string; notice_date: Date | null; end_date: Date | null }>(
        `select status, to_char(notice_date,'YYYY-MM-DD') as notice_date, to_char(end_date,'YYYY-MM-DD') as end_date from leases where id=$1`,
        [id],
      )
    )[0]!;

  it('landlord: 200, lease becomes notice with notice_date today and the planned move-out stored', async () => {
    const res = await notice(w.landlord, w.leaseId);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(
      expect.objectContaining({
        id: w.leaseId,
        status: 'notice',
        noticeDate: '2027-02-05',
        moveOutDate: MOVE_OUT,
      }),
    );
    expect(await row()).toEqual({ status: 'notice', notice_date: '2027-02-05', end_date: MOVE_OUT });
  });

  it('a tenant on the lease can give notice (T(own))', async () => {
    const res = await notice(w.tenant, w.leaseId);
    expect(res.status).toBe(200);
    expect((await row()).status).toBe('notice');
  });

  it('a co-tenant who is not the primary can also give notice', async () => {
    const co = await tenantOn(w.org.id, w.leaseId, ctx, false);
    expect((await notice(co, w.leaseId)).status).toBe(200);
  });

  it('notice made after 18:00 UTC counts as the next Dhaka calendar day', async () => {
    clock.set('2027-02-05T19:30:00.000Z'); // 6 Feb 01:30 in Dhaka
    const res = await notice(w.landlord, w.leaseId, '2027-02-20');
    expect(res.status).toBe(200);
    expect(res.body.data.noticeDate).toBe('2027-02-06');
  });

  it('the unit shows as notice-given: lease stays live so no second lease can start on it', async () => {
    await notice(w.landlord, w.leaseId);
    const res = await w.landlord.agent.post('/api/leases').send({
      unitId: w.unitId,
      tenantEmail: `new-${Date.now()}@test.local`,
      tenantName: 'Next Tenant',
      startDate: '2027-03-01',
      monthlyRentPoisha: 1500000,
      depositPoisha: 2400000,
      householdSize: 2,
      charges: [],
    });
    expect(res.status).toBe(409);
  });

  it('409 CONFLICT when the lease already has a notice (no silent overwrite)', async () => {
    expect((await notice(w.landlord, w.leaseId)).status).toBe(200);
    const again = await notice(w.landlord, w.leaseId, '2027-02-25');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe(ErrorCode.CONFLICT);
    expect((await row()).end_date).toBe(MOVE_OUT);
  });

  it.each(['pending', 'ended', 'ended_with_dues'] as const)('409 CONFLICT for a %s lease', async (status) => {
    const org = w.org;
    const unit = await makeUnit(org.id, w.buildingId, { label: `X-${status}` });
    const id = await makeLease(org.id, unit, org.landlordUserId, { status });
    const res = await notice(w.landlord, id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
    expect((await row(id)).status).toBe(status);
  });

  it.each([
    ['yesterday', '2027-02-04'],
    ['before the lease started', '2025-12-31'],
    ['not a date', 'soon'],
    ['impossible date', '2027-02-30'],
    ['wrong format', '10/02/2027'],
    ['a number', 20270210],
    ['null', null],
  ])('400 VALIDATION_FAILED for moveOutDate %s, nothing changes', async (_n, moveOutDate) => {
    const res = await notice(w.landlord, w.leaseId, moveOutDate);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    expect((await row()).status).toBe('active');
  });

  it('400 VALIDATION_FAILED when moveOutDate is missing', async () => {
    const res = await w.landlord.agent.post(`/api/leases/${w.leaseId}/notice`).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('today is an allowed move-out date', async () => {
    expect((await notice(w.landlord, w.leaseId, '2027-02-05')).status).toBe(200);
  });

  it('caretaker gets 403 FORBIDDEN', async () => {
    const res = await notice(w.caretaker, w.leaseId);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    expect((await row()).status).toBe('active');
  });

  it('a tenant of another lease gets 404 (not 403) and nothing changes', async () => {
    const unit2 = await makeUnit(w.org.id, w.buildingId, { label: 'A2' });
    const lease2 = await makeLease(w.org.id, unit2, w.org.landlordUserId, { status: 'active' });
    const other = await tenantOn(w.org.id, lease2, ctx);
    const res = await notice(other, w.leaseId);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe(ErrorCode.NOT_FOUND);
    expect((await row()).status).toBe('active');
  });

  it('landlord of another org gets 404', async () => {
    const orgB = await makeOrg();
    const landlordB = await landlordOf(ctx, orgB);
    const res = await notice(landlordB, w.leaseId);
    expect(res.status).toBe(404);
    expect((await row()).status).toBe('active');
  });

  it('a tenant of another org gets 404', async () => {
    const orgB = await makeOrg();
    const t = await actorIn(ctx, orgB.id, 'tenant');
    expect((await notice(t, w.leaseId)).status).toBe(404);
  });

  it('404 for a missing lease, 400/404 for a malformed id, 401 without a session', async () => {
    expect((await notice(w.landlord, MISSING)).status).toBe(404);
    expect([400, 404]).toContain((await notice(w.landlord, 'not-a-uuid')).status);
    const anon = await newAgent(ctx).post(`/api/leases/${w.leaseId}/notice`).send({ moveOutDate: MOVE_OUT });
    expect(anon.status).toBe(401);
  });

  it('two concurrent notices: exactly one 200, the other 409, one stored date', async () => {
    const [a, b] = await Promise.all([
      notice(w.landlord, w.leaseId, '2027-02-20'),
      notice(w.tenant, w.leaseId, '2027-02-25'),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? '2027-02-20' : '2027-02-25';
    expect((await row()).end_date).toBe(winner);
  });
});
