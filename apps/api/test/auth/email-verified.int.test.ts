import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, loginAs, newAgent, uniqEmail, type TestCtx } from '../helpers/auth';
import { landlordOf, type Actor } from '../helpers/roles';

/**
 * V16 M1 (.agent/briefs/V16-security.md): a landlord whose email is not verified gets
 * 403 EMAIL_NOT_VERIFIED on the actions that make the app send mail or create data:
 *   POST /buildings, POST /leases, POST /leases/:id/resend-invite, POST /org/invites.
 * `EMAIL_NOT_VERIFIED` is not in `ErrorCode` yet, so the tests use the string literal.
 * Also: per-org invite cap of 50 per day -> 429 RATE_LIMITED on the 51st.
 */
const EMAIL_NOT_VERIFIED = 'EMAIL_NOT_VERIFIED';
const building = (o: Record<string, unknown> = {}) => ({
  name: 'Palm Court',
  address: 'Road 5, House 12',
  area: 'Khulshi',
  city: 'Chattogram',
  ...o,
});

describe('V16 M1: requireVerifiedEmail', () => {
  let ctx: TestCtx;
  let org: Org;
  let bId: string;
  let unitId: string;
  let landlord: Actor; // verified
  let unverified: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    bId = await makeBuilding(org.id);
    unitId = await makeUnit(org.id, bId);
    landlord = await landlordOf(ctx, org);
    // same landlord, then un-verify and sign in again so any session/claim cache is fresh
    await q(`update users set email_verified_at = null where id = $1`, [org.landlordUserId]);
    unverified = {
      ...landlord,
      agent: (await loginAs(newAgent(ctx), landlord.email, landlord.password)).set('X-Org-Id', org.id),
    };
  });

  const lease = (o: Record<string, unknown> = {}) => ({
    unitId,
    tenantEmail: uniqEmail('tenant'),
    tenantName: 'Nusrat Jahan',
    startDate: '2099-01-01',
    monthlyRentPoisha: 1500000,
    depositPoisha: 0,
    householdSize: 2,
    ...o,
  });

  const expectBlocked = (res: { status: number; body: { error?: { code: string } } }) => {
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe(EMAIL_NOT_VERIFIED);
  };
  const reverify = () => q(`update users set email_verified_at = now() where id = $1`, [org.landlordUserId]);

  it('POST /buildings: 403 EMAIL_NOT_VERIFIED and nothing is created; after verifying it works', async () => {
    const before = await q(`select 1 from buildings where org_id = $1`, [org.id]);
    expectBlocked(await unverified.agent.post('/api/buildings').send(building()));
    expect(await q(`select 1 from buildings where org_id = $1`, [org.id])).toHaveLength(before.length);
    await reverify();
    expect((await unverified.agent.post('/api/buildings').send(building())).status).toBe(201);
  });

  it('POST /leases: 403 EMAIL_NOT_VERIFIED, no lease and no invitation created', async () => {
    expectBlocked(await unverified.agent.post('/api/leases').send(lease()));
    expect(await q(`select 1 from leases where org_id = $1`, [org.id])).toHaveLength(0);
    expect(await q(`select 1 from invitations where org_id = $1`, [org.id])).toHaveLength(0);
  });

  it('POST /leases/:id/resend-invite (lease tenant invite): 403 EMAIL_NOT_VERIFIED, no new invitation', async () => {
    await reverify();
    const created = await unverified.agent.post('/api/leases').send(lease());
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const invites = (await q(`select 1 from invitations where lease_id = $1`, [id])).length;

    await q(`update users set email_verified_at = null where id = $1`, [org.landlordUserId]);
    expectBlocked(await unverified.agent.post(`/api/leases/${id}/resend-invite`));
    expect(await q(`select 1 from invitations where lease_id = $1`, [id])).toHaveLength(invites);
  });

  it('POST /org/invites: 403 EMAIL_NOT_VERIFIED and no invitation row', async () => {
    expectBlocked(
      await unverified.agent
        .post('/api/org/invites')
        .send({ email: uniqEmail('care'), role: 'caretaker', buildingIds: [bId] }),
    );
    expect(await q(`select 1 from invitations where org_id = $1`, [org.id])).toHaveLength(0);
  });

  it('a verified landlord is unaffected on all four routes', async () => {
    await reverify();
    expect((await unverified.agent.post('/api/buildings').send(building())).status).toBe(201);
    const l = await unverified.agent.post('/api/leases').send(lease());
    expect(l.status).toBe(201);
    expect((await unverified.agent.post(`/api/leases/${l.body.data.id}/resend-invite`)).status).toBe(200);
    expect(
      (
        await unverified.agent
          .post('/api/org/invites')
          .send({ email: uniqEmail('care'), role: 'caretaker', buildingIds: [bId] })
      ).status,
    ).toBe(201);
  });

  it('reading stays open: an unverified landlord can still list buildings and read /me', async () => {
    expect((await unverified.agent.get('/api/buildings')).status).toBe(200);
    const me = await unverified.agent.get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.emailVerified).toBe(false);
  });
});

describe('V16 M1: per-org invite cap (50 per day)', () => {
  let ctx: TestCtx;
  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(() => resetAll(ctx));

  it('the 51st POST /org/invites in a day is 429 RATE_LIMITED; another org is not affected', async () => {
    const org = await makeOrg();
    const b = await makeBuilding(org.id);
    const landlord = await landlordOf(ctx, org);
    const invite = (a: Actor, buildingId: string) =>
      a.agent
        .post('/api/org/invites')
        .send({ email: uniqEmail('care'), role: 'caretaker', buildingIds: [buildingId] });

    for (let i = 0; i < 50; i++) {
      const r = await invite(landlord, b);
      expect(r.status, `invite #${i + 1}`).toBe(201);
    }
    const over = await invite(landlord, b);
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe(ErrorCode.RATE_LIMITED);
    expect(await q(`select 1 from invitations where org_id = $1`, [org.id])).toHaveLength(50);

    const org2 = await makeOrg();
    const b2 = await makeBuilding(org2.id);
    const landlord2 = await landlordOf(ctx, org2);
    expect((await invite(landlord2, b2)).status).toBe(201);
  });
});
