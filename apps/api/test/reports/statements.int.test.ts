import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';

/**
 * V14 R2: POST /api/reports/statements   (landlord only)
 *   body A { buildingId, month: 'YYYY-MM' }          building statement for one month
 *   body B { leaseId, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }   lease statement for a date range (from <= to)
 *   exactly one of the two shapes, else 400 VALIDATION_FAILED
 *   202 { data: { fileId } }. In ONE transaction the API inserts
 *     - a files row (kind 'statement_pdf', org_id, uploaded_by = the landlord) that the worker fills in when rendered
 *     - an outbox row type 'pdf.render', org_id, payload:
 *         A { fileId, kind: 'statement_pdf', buildingId, month }
 *         B { fileId, kind: 'statement_pdf', leaseId, from, to }
 *   Every call creates a new file + outbox row (no de-duplication: statements are cheap and on request).
 *   Foreign / unknown building or lease -> 404 NOT_FOUND. Caretaker and tenant -> 403.
 */
describe('V14: POST /api/reports/statements (R2)', () => {
  let ctx: TestCtx;
  let org: Org;
  let other: Org;
  let bld: string;
  let lease: string;
  let landlord: Actor;
  let caretaker: Actor;
  let tenant: Actor;
  let foreignBuilding: string;
  let foreignLease: string;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    other = await makeOrg();
    bld = await makeBuilding(org.id);
    lease = await makeLease(org.id, await makeUnit(org.id, bld), org.landlordUserId);
    foreignBuilding = await makeBuilding(other.id);
    foreignLease = await makeLease(other.id, await makeUnit(other.id, foreignBuilding), other.landlordUserId);
    landlord = await landlordOf(ctx, org);
    caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bld] });
    tenant = await actorIn(ctx, org.id, 'tenant');
  });

  const files = () =>
    q<{ id: string; org_id: string; kind: string; uploaded_by: string }>(
      `select id, org_id, kind, uploaded_by from files`,
    );
  const renders = () =>
    q<{ org_id: string; status: string; payload: Record<string, unknown> }>(
      `select org_id, status, payload from outbox where type = 'pdf.render'`,
    );

  it('building statement: 202, a statement_pdf file and exactly one pdf.render job in the same transaction', async () => {
    const res = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    expect(res.status).toBe(202);
    const fileId = res.body.data.fileId as string;
    expect(fileId).toMatch(/^[0-9a-f-]{36}$/);
    const f = await files();
    expect(f).toEqual([{ id: fileId, org_id: org.id, kind: 'statement_pdf', uploaded_by: landlord.userId }]);
    const r = await renders();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ org_id: org.id, status: 'pending' });
    expect(r[0]!.payload).toMatchObject({ fileId, kind: 'statement_pdf', buildingId: bld, month: '2026-02' });
  });

  it('lease statement: 202 with leaseId, from, to in the job payload', async () => {
    const res = await landlord.agent
      .post('/api/reports/statements')
      .send({ leaseId: lease, from: '2026-01-01', to: '2026-02-28' });
    expect(res.status).toBe(202);
    const r = await renders();
    expect(r).toHaveLength(1);
    expect(r[0]!.payload).toMatchObject({
      fileId: res.body.data.fileId,
      kind: 'statement_pdf',
      leaseId: lease,
      from: '2026-01-01',
      to: '2026-02-28',
    });
  });

  it('two requests make two files and two jobs (no de-duplication)', async () => {
    const a = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    const b = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    expect(a.body.data.fileId).not.toBe(b.body.data.fileId);
    expect(await files()).toHaveLength(2);
    expect(await renders()).toHaveLength(2);
  });

  it("another organisation's building or lease is 404 and writes nothing", async () => {
    // control: the same landlord's own building works (1 file + 1 job), so a 404 below is not just "route missing"
    expect(
      (await landlord.agent.post('/api/reports/statements').send({ buildingId: bld, month: '2026-02' }))
        .status,
    ).toBe(202);
    const b = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: foreignBuilding, month: '2026-02' });
    expect(b.status).toBe(404);
    expect(b.body.error.code).toBe(ErrorCode.NOT_FOUND);
    const l = await landlord.agent
      .post('/api/reports/statements')
      .send({ leaseId: foreignLease, from: '2026-01-01', to: '2026-02-28' });
    expect(l.status).toBe(404);
    const unknown = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: '00000000-0000-4000-8000-000000000000', month: '2026-02' });
    expect(unknown.status).toBe(404);
    expect(await files()).toHaveLength(1); // only the control request
    expect(await renders()).toHaveLength(1);
  });

  it.each([
    ['neither shape', {}],
    [
      'both shapes',
      { buildingId: 'B', month: '2026-02', leaseId: 'L', from: '2026-01-01', to: '2026-01-31' },
    ],
    ['bad month', { buildingId: 'B', month: '2026-13' }],
    ['month not YYYY-MM', { buildingId: 'B', month: '2026-02-01' }],
    ['from after to', { leaseId: 'L', from: '2026-03-01', to: '2026-02-01' }],
    ['bad date', { leaseId: 'L', from: 'yesterday', to: '2026-02-01' }],
    ['missing to', { leaseId: 'L', from: '2026-01-01' }],
    ['not uuid ids', { buildingId: 'nope', month: '2026-02' }],
  ])('validation: %s is 400 VALIDATION_FAILED', async (_name, body) => {
    const payload = JSON.parse(
      JSON.stringify(body).replace('"B"', JSON.stringify(bld)).replace('"L"', JSON.stringify(lease)),
    );
    const res = await landlord.agent.post('/api/reports/statements').send(payload);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    expect(await renders()).toHaveLength(0);
  });

  it('caretaker 403, tenant 403, anonymous 401', async () => {
    for (const a of [caretaker, tenant]) {
      const res = await a.agent.post('/api/reports/statements').send({ buildingId: bld, month: '2026-02' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    const anon = await request(ctx.app)
      .post('/api/reports/statements')
      .set('X-Org-Id', org.id)
      .send({ buildingId: bld, month: '2026-02' });
    expect([401, 403]).toContain(anon.status);
    expect(await renders()).toHaveLength(0);
  });

  it('a suspended org gets 423 ORG_SUSPENDED', async () => {
    await q(`update organizations set status = 'suspended' where id = $1`, [org.id]);
    const res = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    expect(res.status).toBe(423);
    expect(res.body.error.code).toBe(ErrorCode.ORG_SUSPENDED);
  });
});
