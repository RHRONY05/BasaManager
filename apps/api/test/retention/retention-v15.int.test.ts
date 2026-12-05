import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createPrisma, type Db } from '../../src/config/db';
import { createLogger } from '../../src/lib/logger';
import { storage } from '../../src/config/storage';
import { workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import {
  makeOrg,
  makeBuilding,
  makeUnit,
  makeLease,
  makeFile,
  makePayment,
  makeMaintenanceRequest,
  type Org,
} from '../helpers/factories';
import { buildTestApp, resetAll, insertUser, type TestCtx } from '../helpers/auth';
import { landlordOf, type Actor } from '../helpers/roles';
import { runRetention } from '../../../worker/src/jobs/retention';

/**
 * V15 retention additions (04 "Scheduled jobs": retention = documents of leases ended > 365 days [V13],
 * expired tokens/sessions, done outbox > 30 days, retry failed object deletes [V13]; issue #37 part 2).
 * Interface: `runRetention(ctx)` additionally returns
 *   { documentsDeleted, orphanFilesDeleted, outboxRowsDeleted, sessionsDeleted, authTokensDeleted }
 * (numbers of rows removed by each new step in that run; the V13 `documentsDeleted` is unchanged).
 *
 *  - orphan files: `files` of kind document | maintenance_photo | payment_proof (the kinds a user can upload) with
 *    created_at <= now - 24 h, deleted_at null, and referenced by NO documents.file_id, maintenance_events.file_id,
 *    payments.proof_file_id. They are tombstoned, their stored object (and thumbnail) deleted, and the row is gone
 *    (document kind: hard-deleted as in V13; other kinds may stay as a tombstone with object_deleted_at set, which
 *    the V13 retry step already produces). System kinds (receipt_pdf, statement_pdf, settlement_pdf) are never
 *    treated as orphans. Files of suspended organisations are skipped (jobs skip suspended orgs).
 *  - outbox: rows with status 'done' and created_at older than 30 days are deleted; pending, processing and failed
 *    rows are kept whatever their age.
 *  - sessions: rows whose expires_at is more than 60 days in the past are deleted (03); newer ones stay.
 *  - auth_tokens: rows whose expires_at is in the past are deleted; unexpired ones stay.
 */
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);
const NOW = new Date('2027-02-05T10:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const H = 3_600_000;
const D = 24 * H;

describe('V15: retention job, orphan files / outbox / sessions / tokens', () => {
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

  const run = () =>
    runRetention({
      prisma: workerPrisma,
      redis: ctx.redis,
      logger: createLogger({ isTest: true }),
      now: () => NOW,
    });
  const exists = (publicId: string): Promise<boolean> =>
    storage.read(publicId).then(
      () => true,
      () => false,
    );

  /** A real upload through the API (row + stored object), back-dated to `createdAt`. */
  async function upload(
    kind: 'document' | 'maintenance_photo' | 'payment_proof',
    createdAt: Date,
    a = landlord,
  ) {
    let res;
    if (kind === 'document') {
      res = await a.agent.post('/api/files').field('kind', kind).attach('file', PDF, {
        filename: 'a.pdf',
        contentType: 'application/pdf',
      });
    } else {
      // the smallest valid PNG
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      );
      res = await a.agent.post('/api/files').field('kind', kind).attach('file', png, {
        filename: 'a.png',
        contentType: 'image/png',
      });
    }
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const fileId = res.body.data.fileId as string;
    await q(`update files set created_at = $2, updated_at = $2 where id = $1`, [fileId, createdAt]);
    const publicId = (await q<{ public_id: string }>(`select public_id from files where id=$1`, [fileId]))[0]!
      .public_id;
    return { fileId, publicId };
  }
  /** Gone = no row, or a tombstone whose stored object is confirmed deleted (V13 behaviour for non-document kinds). */
  const rowGone = async (fileId: string): Promise<boolean> => {
    const r = await q<{ deleted_at: Date | null; object_deleted_at: Date | null }>(
      `select deleted_at, object_deleted_at from files where id=$1`,
      [fileId],
    );
    return r.length === 0 || (r[0]!.deleted_at !== null && r[0]!.object_deleted_at !== null);
  };
  const rowKept = async (fileId: string): Promise<boolean> =>
    (await q<{ deleted_at: Date | null }>(`select deleted_at from files where id=$1`, [fileId]))[0]
      ?.deleted_at === null;

  describe('#37 part 2: unattached files', () => {
    it('deletes unattached uploads older than 24 h (row + stored object) for every user-upload kind', async () => {
      const files = [
        await upload('document', ago(25 * H)),
        await upload('maintenance_photo', ago(30 * H)),
        await upload('payment_proof', ago(48 * H)),
      ];
      for (const f of files) expect(await exists(f.publicId)).toBe(true);

      const res = await run();
      expect(res.orphanFilesDeleted).toBe(3);
      for (const f of files) {
        expect(await rowGone(f.fileId), `row ${f.fileId}`).toBe(true);
        expect(await exists(f.publicId), `object ${f.publicId}`).toBe(false);
      }
    });

    it('keeps unattached uploads younger than 24 h (the user may still be filling in the form)', async () => {
      const fresh = await upload('document', ago(23 * H + 59 * 60_000));
      const justNow = await upload('payment_proof', ago(60_000));
      const old = await upload('document', ago(24 * H + 60_000));
      const res = await run();
      expect(res.orphanFilesDeleted).toBe(1);
      for (const f of [fresh, justNow]) {
        expect(await rowKept(f.fileId)).toBe(true);
        expect(await exists(f.publicId)).toBe(true);
      }
      expect(await rowGone(old.fileId)).toBe(true);
    });

    it('keeps old files that are attached to a document, a maintenance event or a payment proof', async () => {
      const b = await makeBuilding(org.id);
      const unit = await makeUnit(org.id, b);
      const lease = await makeLease(org.id, unit, org.landlordUserId);
      const asDoc = await upload('document', ago(5 * D));
      const doc = await landlord.agent
        .post(`/api/leases/${lease}/documents`)
        .send({ kind: 'agreement', fileId: asDoc.fileId });
      expect(doc.status).toBe(201);

      const asPhoto = await upload('maintenance_photo', ago(5 * D));
      const request = await makeMaintenanceRequest(org.id, b, unit, lease, org.landlordUserId);
      await q(
        `insert into maintenance_events (org_id, request_id, actor_id, kind, file_id) values ($1,$2,$3,'photo',$4)`,
        [org.id, request, org.landlordUserId, asPhoto.fileId],
      );

      const asProof = await upload('payment_proof', ago(5 * D));
      const payment = await makePayment(org.id, lease, org.landlordUserId);
      await q(`update payments set proof_file_id = $2 where id = $1`, [payment, asProof.fileId]);

      const orphan = await upload('document', ago(5 * D));

      const res = await run();
      expect(res.orphanFilesDeleted).toBe(1);
      for (const f of [asDoc, asPhoto, asProof]) {
        expect(await rowKept(f.fileId), f.fileId).toBe(true);
        expect(await exists(f.publicId), f.publicId).toBe(true);
      }
      expect(await rowGone(orphan.fileId)).toBe(true);
    });

    it('never treats system files (receipt, statement, settlement PDFs) as orphans', async () => {
      const ids: string[] = [];
      for (const kind of ['receipt_pdf', 'statement_pdf', 'settlement_pdf']) {
        const id = await makeFile(org.id, org.landlordUserId, kind);
        await q(`update files set created_at = $2 where id = $1`, [id, ago(10 * D)]);
        ids.push(id);
      }
      const res = await run();
      expect(res.orphanFilesDeleted).toBe(0);
      for (const id of ids) expect(await rowKept(id)).toBe(true);
    });

    it('sweeps every organisation, but skips suspended ones', async () => {
      const orgB = await makeOrg();
      const orgC = await makeOrg();
      await q(`update organizations set status='suspended' where id=$1`, [orgC.id]);
      const a = await makeFile(org.id, org.landlordUserId, 'document');
      const b = await makeFile(orgB.id, orgB.landlordUserId, 'payment_proof');
      const c = await makeFile(orgC.id, orgC.landlordUserId, 'document');
      await q(`update files set created_at = $1 where id = any($2::uuid[])`, [ago(3 * D), [a, b, c]]);
      const res = await run();
      expect(res.orphanFilesDeleted).toBe(2);
      expect(await rowGone(a)).toBe(true);
      expect(await rowGone(b)).toBe(true);
      expect(await rowKept(c)).toBe(true);
    });

    it('is idempotent and tolerates an object that is already missing from storage', async () => {
      const gone = await makeFile(org.id, org.landlordUserId, 'document'); // row only, no stored object
      await q(`update files set created_at = $2 where id = $1`, [gone, ago(2 * D)]);
      expect((await run()).orphanFilesDeleted).toBe(1);
      expect((await run()).orphanFilesDeleted).toBe(0);
      expect(await rowGone(gone)).toBe(true);
    });

    it('does not race with an upload that is being attached right now: an attached file survives a concurrent run', async () => {
      const b = await makeBuilding(org.id);
      const lease = await makeLease(org.id, await makeUnit(org.id, b), org.landlordUserId);
      const f = await upload('document', ago(30 * H));
      const [, attach] = await Promise.all([
        run(),
        landlord.agent.post(`/api/leases/${lease}/documents`).send({ kind: 'agreement', fileId: f.fileId }),
      ]);
      // whichever wins, the data is consistent: either the document exists and its file is intact,
      // or the attach was refused and the file is gone. Never a document pointing at a deleted file.
      const docs = await q(`select file_id from documents where lease_id=$1`, [lease]);
      if (attach.status === 201) {
        expect(docs).toHaveLength(1);
        expect(await rowKept(f.fileId)).toBe(true);
        expect(await exists(f.publicId)).toBe(true);
      } else {
        expect(docs).toHaveLength(0);
        expect(await rowGone(f.fileId)).toBe(true);
      }
    });
  });

  describe('done outbox rows older than 30 days', () => {
    const insertOutbox = (status: string, createdAt: Date, type = 'bill.issued') =>
      q<{ id: string }>(
        `insert into outbox (org_id, type, payload, status, created_at, updated_at) values ($1,$2,$3,$4::outbox_status,$5,$5) returning id`,
        [org.id, type, JSON.stringify({ n: randomUUID() }), status, createdAt],
      ).then((r) => r[0]!.id);
    const present = async (id: string) => (await q(`select 1 from outbox where id=$1`, [id])).length === 1;

    it('deletes done rows older than 30 days; keeps younger done rows', async () => {
      const old = await insertOutbox('done', ago(31 * D));
      const old2 = await insertOutbox('done', ago(400 * D), 'lease.ended');
      const young = await insertOutbox('done', ago(29 * D));
      const res = await run();
      expect(res.outboxRowsDeleted).toBe(2);
      expect(await present(old)).toBe(false);
      expect(await present(old2)).toBe(false);
      expect(await present(young)).toBe(true);
    });

    it('keeps pending, processing and failed rows however old they are', async () => {
      const ids = [
        await insertOutbox('pending', ago(90 * D)),
        await insertOutbox('processing', ago(90 * D)),
        await insertOutbox('failed', ago(90 * D)),
      ];
      const res = await run();
      expect(res.outboxRowsDeleted).toBe(0);
      for (const id of ids) expect(await present(id)).toBe(true);
    });

    it('also removes done rows that belong to no organisation (org_id null)', async () => {
      const id = (
        await q<{ id: string }>(
          `insert into outbox (org_id, type, payload, status, created_at, updated_at)
           values (null,'user.verify_email','{}','done',$1,$1) returning id`,
          [ago(45 * D)],
        )
      )[0]!.id;
      expect((await run()).outboxRowsDeleted).toBe(1);
      expect(await present(id)).toBe(false);
    });
  });

  describe('expired sessions and tokens', () => {
    it('deletes sessions expired more than 60 days ago; keeps newer and live ones', async () => {
      const u = (await insertUser()).id;
      const session = (expiresAt: Date) =>
        q<{ id: string }>(
          `insert into sessions (user_id, family_id, token_hash, expires_at) values ($1,$2,$3,$4) returning id`,
          [u, randomUUID(), Buffer.from(randomUUID()), expiresAt],
        ).then((r) => r[0]!.id);
      const veryOld = await session(ago(61 * D));
      const recentlyExpired = await session(ago(59 * D));
      const live = await session(new Date(NOW.getTime() + 20 * D));
      const res = await run();
      expect(res.sessionsDeleted).toBe(1);
      const left = (await q<{ id: string }>(`select id from sessions where user_id=$1`, [u])).map(
        (r) => r.id,
      );
      expect(left.sort()).toEqual([recentlyExpired, live].sort());
      expect(left).not.toContain(veryOld);
    });

    it('deletes expired auth tokens (used or not); keeps unexpired ones', async () => {
      const u = (await insertUser()).id;
      const token = (expiresAt: Date, usedAt: Date | null = null) =>
        q<{ id: string }>(
          `insert into auth_tokens (kind, user_id, token_hash, expires_at, used_at) values ('password_reset',$1,$2,$3,$4) returning id`,
          [u, Buffer.from(randomUUID()), expiresAt, usedAt],
        ).then((r) => r[0]!.id);
      const expired = await token(ago(2 * D));
      const expiredUsed = await token(ago(5 * D), ago(6 * D));
      const valid = await token(new Date(NOW.getTime() + D));
      const res = await run();
      expect(res.authTokensDeleted).toBe(2);
      const left = (await q<{ id: string }>(`select id from auth_tokens where user_id=$1`, [u])).map(
        (r) => r.id,
      );
      expect(left).toEqual([valid]);
      expect([expired, expiredUsed]).not.toContain(valid);
    });
  });

  it('writes its totals into the job_runs row details and still returns the V13 documentsDeleted', async () => {
    const f = await makeFile(org.id, org.landlordUserId, 'document');
    await q(`update files set created_at = $2 where id = $1`, [f, ago(3 * D)]);
    const res = await run();
    expect(res).toEqual(
      expect.objectContaining({
        documentsDeleted: 0,
        orphanFilesDeleted: 1,
        outboxRowsDeleted: 0,
        sessionsDeleted: 0,
        authTokensDeleted: 0,
      }),
    );
    const runs = await q<{ status: string; details: Record<string, unknown> }>(
      `select status, details from job_runs where job='retention'`,
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe('ok');
    expect(runs[0]!.details).toEqual(expect.objectContaining({ orphanFilesDeleted: 1 }));
  });
});
