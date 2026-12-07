import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, type Actor } from '../helpers/roles';

/**
 * V16 review #15: a proof file linked only to rejected claims may be attached again (the tenant fixes the
 * claim and resubmits with the same photo). A proof backing a pending or confirmed payment stays 409.
 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describe('V16: proof reuse after a rejected claim', () => {
  let ctx: TestCtx;
  let org: Org;
  let lease: string;
  let caretaker: Actor;
  let tenant: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    const b = await makeBuilding(org.id);
    lease = await makeLease(org.id, await makeUnit(org.id, b), org.landlordUserId);
    caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b] });
    tenant = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
      [org.id, lease, tenant.membershipId],
    );
  });

  const upload = async (a: Actor): Promise<string> => {
    const res = await a.agent
      .post('/api/files')
      .field('kind', 'payment_proof')
      .attach('file', PNG, { filename: 'proof.png', contentType: 'image/png' });
    expect(res.status).toBe(201);
    return res.body.data.fileId as string;
  };
  const claim = (proofFileId: string) =>
    tenant.agent
      .post('/api/payments/claims')
      .send({ leaseId: lease, amountPoisha: 500000, method: 'cash', paidOn: '2026-03-05', proofFileId });

  it('a proof linked only to a rejected claim can back a new claim; a pending one cannot', async () => {
    const proof = await upload(tenant);
    const first = await claim(proof);
    expect(first.status).toBe(201);

    // still pending: reuse refused
    const pendingReuse = await claim(proof);
    expect(pendingReuse.status).toBe(409);
    expect(pendingReuse.body.error.code).toBe(ErrorCode.CONFLICT);

    const rej = await caretaker.agent
      .post(`/api/payments/${first.body.data.id}/reject`)
      .send({ reason: 'Amount does not match' });
    expect(rej.status).toBe(200);

    const again = await claim(proof);
    expect(again.status).toBe(201);
    expect(again.body.data.proofFileId).toBe(proof);

    // the new claim is pending again, so a third use is refused
    expect((await claim(proof)).status).toBe(409);
  });
});
