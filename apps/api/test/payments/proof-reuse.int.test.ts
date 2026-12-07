import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';

/**
 * V16 M3 (.agent/briefs/V16-security.md): `POST /payments` (staff record) may only attach a proof file that
 * the caller uploaded himself and that is not already linked to another payment; otherwise 409 CONFLICT
 * and no payment is created. A caretaker of building 1 must not be able to attach the proof of building 2.
 */
// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describe('V16 M3: proof file reuse on POST /payments', () => {
  let ctx: TestCtx;
  let org: Org;
  let lease1: string;
  let lease2: string;
  let landlord: Actor;
  let caretaker1: Actor; // building 1 only
  let caretaker2: Actor; // building 2 only

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    const b1 = await makeBuilding(org.id, { name: 'One' });
    const b2 = await makeBuilding(org.id, { name: 'Two' });
    lease1 = await makeLease(org.id, await makeUnit(org.id, b1), org.landlordUserId);
    lease2 = await makeLease(org.id, await makeUnit(org.id, b2), org.landlordUserId);
    landlord = await landlordOf(ctx, org);
    caretaker1 = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b1] });
    caretaker2 = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [b2] });
  });

  const upload = async (a: Actor): Promise<string> => {
    const res = await a.agent
      .post('/api/files')
      .field('kind', 'payment_proof')
      .attach('file', PNG, { filename: 'proof.png', contentType: 'image/png' });
    expect(res.status).toBe(201);
    return res.body.data.fileId as string;
  };
  const record = (a: Actor, leaseId: string, proofFileId?: string) =>
    a.agent.post('/api/payments').send({
      leaseId,
      amountPoisha: 500000,
      method: 'cash',
      paidOn: '2026-03-05',
      ...(proofFileId ? { proofFileId } : {}),
    });
  const paymentCount = async (): Promise<number> =>
    Number((await q<{ n: string }>(`select count(*)::text as n from payments`))[0]!.n);

  it("409 CONFLICT when the proof was uploaded by someone else (caretaker 1 uses caretaker 2's proof); no payment created", async () => {
    const foreign = await upload(caretaker2);
    const res = await record(caretaker1, lease1, foreign);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
    expect(await paymentCount()).toBe(0);
  });

  it('409 CONFLICT when the landlord attaches a file a caretaker uploaded (uploader must be the caller)', async () => {
    const foreign = await upload(caretaker1);
    const res = await record(landlord, lease1, foreign);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
    expect(await paymentCount()).toBe(0);
  });

  it('409 CONFLICT when the proof is already linked to another payment (same uploader)', async () => {
    const proof = await upload(caretaker1);
    const first = await record(caretaker1, lease1, proof);
    expect(first.status).toBe(201);
    const again = await record(caretaker1, lease1, proof);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe(ErrorCode.CONFLICT);
    expect(await paymentCount()).toBe(1);
  });

  it('409 CONFLICT when the proof is already linked to a payment of a lease the caller manages elsewhere (landlord, two leases)', async () => {
    const proof = await upload(landlord);
    expect((await record(landlord, lease1, proof)).status).toBe(201);
    const res = await record(landlord, lease2, proof);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(ErrorCode.CONFLICT);
    expect(await paymentCount()).toBe(1);
  });

  it('own, unlinked proof still works (201) and is linked; no proof at all still works', async () => {
    const proof = await upload(caretaker1);
    const res = await record(caretaker1, lease1, proof);
    expect(res.status).toBe(201);
    expect(res.body.data.proofFileId).toBe(proof);
    expect((await record(caretaker1, lease1)).status).toBe(201);
  });

  it('two parallel records with the same own proof: exactly one 201, the other 409', async () => {
    const proof = await upload(landlord);
    const results = await Promise.all([record(landlord, lease1, proof), record(landlord, lease2, proof)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await paymentCount()).toBe(1);
  });
});
