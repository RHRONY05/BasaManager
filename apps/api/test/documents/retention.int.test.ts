import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createPrisma, type Db } from '../../src/config/db';
import { createLogger } from '../../src/lib/logger';
import { storage } from '../../src/config/storage';
import { workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { landlordOf, type Actor } from '../helpers/roles';
// Missing until V13. Interface (defined here, reported to the lead):
//   runRetention(ctx: JobContext): Promise<{ documentsDeleted: number }>
// Documents part only: every document whose lease has end_date more than 365 days before ctx.now() (status
// ended / ended_with_dues) is deleted with its files row and its stored object. Idempotent (a second run deletes 0).
import { runRetention } from '../../../worker/src/jobs/retention';

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);
const daysAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('V13: retention job, documents part', () => {
  let ctx: TestCtx;
  let workerPrisma: Db;
  let org: Org;
  let landlord: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
    workerPrisma = createPrisma(workerUrl());
  });
  afterAll(async () => {
    await workerPrisma.$disconnect();
    await ctx.close();
  });
  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    landlord = await landlordOf(ctx, org);
  });

  async function leaseWithDoc(status: 'ended' | 'ended_with_dues' | 'active', endedDaysAgo: number | null) {
    const b = await makeBuilding(org.id);
    const lease = await makeLease(org.id, await makeUnit(org.id, b), org.landlordUserId, { status });
    if (endedDaysAgo !== null)
      await q(`update leases set end_date = $2 where id = $1`, [lease, daysAgo(endedDaysAgo)]);
    const up = await landlord.agent.post('/api/files').field('kind', 'document').attach('file', PDF, {
      filename: 'a.pdf',
      contentType: 'application/pdf',
    });
    expect(up.status).toBe(201);
    const fileId = up.body.data.fileId as string;
    const doc = await landlord.agent
      .post(`/api/leases/${lease}/documents`)
      .send({ kind: 'agreement', fileId });
    expect(doc.status).toBe(201);
    const publicId = (await q<{ public_id: string }>(`select public_id from files where id=$1`, [fileId]))[0]!
      .public_id;
    return { docId: doc.body.data.id as string, fileId, publicId };
  }
  const exists = (publicId: string): Promise<boolean> =>
    storage.read(publicId).then(
      () => true,
      () => false,
    );
  const run = () =>
    runRetention({
      prisma: workerPrisma,
      redis: ctx.redis,
      logger: createLogger({ isTest: true }),
      now: () => new Date(),
    });

  it('deletes documents of leases ended > 365 days (rows + objects); keeps 364 days, ended_with_dues and live leases', async () => {
    const old = await leaseWithDoc('ended', 366);
    const oldDues = await leaseWithDoc('ended_with_dues', 400);
    const recent = await leaseWithDoc('ended_with_dues', 364);
    const live = await leaseWithDoc('active', null);

    const first = await run();
    expect(first.documentsDeleted).toBe(2);

    for (const gone of [old, oldDues]) {
      expect(await q(`select 1 from documents where id=$1`, [gone.docId])).toHaveLength(0);
      expect(await q(`select 1 from files where id=$1`, [gone.fileId])).toHaveLength(0);
      expect(await exists(gone.publicId)).toBe(false);
    }
    for (const kept of [recent, live]) {
      expect(await q(`select 1 from documents where id=$1`, [kept.docId])).toHaveLength(1);
      expect(await q(`select 1 from files where id=$1`, [kept.fileId])).toHaveLength(1);
      expect(await exists(kept.publicId)).toBe(true);
    }
  });

  it('is idempotent: a second run deletes nothing more', async () => {
    await leaseWithDoc('ended', 500);
    expect((await run()).documentsDeleted).toBe(1);
    expect((await run()).documentsDeleted).toBe(0);
  });
});
