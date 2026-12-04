import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { ErrorCode } from '@bm/shared/errors';
import { q, asApp } from '../helpers/pg';
import { insertUser, loginAs, newAgent, buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { makeOrg, makeBuilding, makeUnit, makeLease, type Org } from '../helpers/factories';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { storage } from '../../src/config/storage';

/**
 * Interface (V13 brief + 04-API.md). Enveloped bodies.
 *  GET    /leases/:id/documents -> 200 { data: Document[] }
 *  POST   /leases/:id/documents -> 201 { data: Document }  body { kind: 'nid_front'|'nid_back'|'agreement'|'other', fileId }
 *  DELETE /documents/:id        -> 200 or 204, landlord only; deletes documents row, files row AND the stored object
 *  GET    /files/:id/url        -> for kind=document: landlord or the lease's tenant only
 *  POST   /files (kind=document)-> PDF/JPG/PNG by sniffing, <= 5 MB: 415 UNSUPPORTED_MEDIA_TYPE / 413 PAYLOAD_TOO_LARGE
 *  Document = { id, leaseId, kind, fileId, mime, sizeBytes, uploadedBy{id,fullName}, createdAt }
 * Decisions where the docs are silent (the implementer must match these):
 *  - attaching a fileId that does not exist / is not kind=document / was uploaded by someone else / is in another org -> 400 or 404
 *  - attaching a file that is already attached to a document -> 409 CONFLICT
 *  - a platform admin without a membership of the org is refused with 403 or 404
 *  - a caretaker uploading kind=document is refused with 403 or 404 (RLS forbids the files row anyway)
 *  - a signed URL is a bearer capability (cookie-less by design, see V9 files tests), so "a copied URL used by a
 *    caretaker session" is NOT tested; the caretaker is blocked at URL issuing time instead.
 */
const MISSING = '00000000-0000-4000-8000-000000000000';
const MB = 1024 * 1024;
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const localPath = (url: string): string => {
  const u = new URL(url, 'http://localhost');
  return u.pathname + u.search;
};

describe('V13: tenant documents (D1-D3)', () => {
  let ctx: TestCtx;
  let org: Org;
  let building: string;
  let lease: string;
  let lease2: string;
  let landlord: Actor;
  let caretaker: Actor;
  let tenant: Actor;
  let tenant2: Actor;
  let outsider: Actor;
  let admin: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());

  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    building = await makeBuilding(org.id);
    lease = await makeLease(org.id, await makeUnit(org.id, building), org.landlordUserId);
    lease2 = await makeLease(org.id, await makeUnit(org.id, building), org.landlordUserId);
    landlord = await landlordOf(ctx, org);
    caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [building] });
    tenant = await actorIn(ctx, org.id, 'tenant');
    tenant2 = await actorIn(ctx, org.id, 'tenant');
    for (const [l, t] of [
      [lease, tenant],
      [lease2, tenant2],
    ] as const) {
      await q(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1,$2,$3,true)`,
        [org.id, l, t.membershipId],
      );
    }
    outsider = await landlordOf(ctx, await makeOrg());
    const u = await insertUser();
    await q(`update users set is_platform_admin = true where id = $1`, [u.id]);
    admin = {
      agent: (await loginAs(newAgent(ctx), u.email, u.password)).set('X-Org-Id', org.id),
      userId: u.id,
      membershipId: '',
      email: u.email,
      password: u.password,
    };
  });

  // ── helpers ────────────────────────────────────────────────────────────────────────────────────
  const upload = (a: Actor, buf: Buffer, filename: string, contentType: string, kind = 'document') =>
    a.agent.post('/api/files').field('kind', kind).attach('file', buf, { filename, contentType });
  const uploadPdf = async (a: Actor): Promise<string> => {
    const res = await upload(a, PDF, 'agreement.pdf', 'application/pdf');
    expect(res.status).toBe(201);
    return res.body.data.fileId as string;
  };
  const attach = (a: Actor, leaseId: string, fileId: string, kind = 'agreement') =>
    a.agent.post(`/api/leases/${leaseId}/documents`).send({ kind, fileId });
  /** A document on `lease` created through the API by `by`. */
  async function makeDoc(by: Actor = landlord, leaseId = lease): Promise<{ id: string; fileId: string }> {
    const fileId = await uploadPdf(by);
    const res = await attach(by, leaseId, fileId);
    expect(res.status).toBe(201);
    return { id: res.body.data.id as string, fileId };
  }
  const count = async (table: string): Promise<number> =>
    Number((await q<{ n: string }>(`select count(*)::text as n from ${table}`))[0]!.n);
  const publicIdOf = async (fileId: string): Promise<string> =>
    (await q<{ public_id: string }>(`select public_id from files where id=$1`, [fileId]))[0]!.public_id;

  // ── list / create / view ───────────────────────────────────────────────────────────────────────
  describe('GET and POST /leases/:id/documents', () => {
    it('landlord attaches a document: 201 with the documented shape; row stored', async () => {
      const fileId = await uploadPdf(landlord);
      const res = await attach(landlord, lease, fileId, 'nid_front');
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({
        leaseId: lease,
        kind: 'nid_front',
        fileId,
        mime: 'application/pdf',
        uploadedBy: { id: landlord.userId, fullName: 'Landlord' },
      });
      expect(res.body.data.sizeBytes).toBe(PDF.length);
      expect(typeof res.body.data.createdAt).toBe('string');
      const row = (
        await q<{ org_id: string; lease_id: string; uploaded_by: string }>(
          `select org_id, lease_id, uploaded_by from documents where id=$1`,
          [res.body.data.id],
        )
      )[0];
      expect(row).toEqual({ org_id: org.id, lease_id: lease, uploaded_by: landlord.userId });
    });

    it('the lease tenant can attach and list; the list shows both', async () => {
      const a = await attach(landlord, lease, await uploadPdf(landlord), 'agreement');
      const b = await attach(tenant, lease, await uploadPdf(tenant), 'nid_back');
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      for (const who of [landlord, tenant]) {
        const list = await who.agent.get(`/api/leases/${lease}/documents`);
        expect(list.status).toBe(200);
        expect(list.body.data.map((d: { id: string }) => d.id).sort()).toEqual(
          [a.body.data.id, b.body.data.id].sort(),
        );
      }
    });

    it('another tenant gets 404 on list and create; other-org landlord 404; missing lease 404', async () => {
      await makeDoc();
      const f = await uploadPdf(tenant2);
      expect((await tenant2.agent.get(`/api/leases/${lease}/documents`)).status).toBe(404);
      expect((await attach(tenant2, lease, f)).status).toBe(404);
      expect((await outsider.agent.get(`/api/leases/${lease}/documents`)).status).toBe(404);
      expect((await landlord.agent.get(`/api/leases/${MISSING}/documents`)).status).toBe(404);
      expect(await count('documents')).toBe(1);
    });

    it('caretaker (even assigned to the building) gets 404 on list and create, and nothing is stored', async () => {
      await makeDoc();
      const f = await uploadPdf(landlord);
      const list = await caretaker.agent.get(`/api/leases/${lease}/documents`);
      expect(list.status).toBe(404);
      expect(list.body.error.code).toBe(ErrorCode.NOT_FOUND);
      expect((await attach(caretaker, lease, f)).status).toBe(404);
      expect(await count('documents')).toBe(1);
    });

    it('platform admin without membership cannot list or create (403 or 404)', async () => {
      await makeDoc();
      expect([403, 404]).toContain((await admin.agent.get(`/api/leases/${lease}/documents`)).status);
      expect([403, 404]).toContain((await attach(admin, lease, MISSING)).status);
    });

    it('401 without a session', async () => {
      expect((await request(ctx.app).get(`/api/leases/${lease}/documents`)).status).toBe(401);
    });

    it('validation: unknown kind -> 400 VALIDATION_FAILED; missing fileId -> 400', async () => {
      const f = await uploadPdf(landlord);
      const bad = await attach(landlord, lease, f, 'passport');
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
      const none = await landlord.agent.post(`/api/leases/${lease}/documents`).send({ kind: 'other' });
      expect(none.status).toBe(400);
    });
  });

  describe('fileId rules', () => {
    it('must be a document-kind file: a payment_proof file is refused', async () => {
      const proof = await upload(landlord, PNG, 'p.png', 'image/png', 'payment_proof');
      const res = await attach(landlord, lease, proof.body.data.fileId);
      expect([400, 404]).toContain(res.status);
      expect(await count('documents')).toBe(0);
      // positive control: a legitimate attach still works (so the refusals above are not just a missing route)
      expect((await attach(landlord, lease, await uploadPdf(landlord))).status).toBe(201);
    });

    it("must have been uploaded by the caller (tenant cannot attach the landlord's file and vice versa)", async () => {
      const landlordFile = await uploadPdf(landlord);
      const tenantFile = await uploadPdf(tenant);
      expect([400, 404]).toContain((await attach(tenant, lease, landlordFile)).status);
      expect([400, 404]).toContain((await attach(landlord, lease, tenantFile)).status);
      expect(await count('documents')).toBe(0);
      // positive control: a legitimate attach still works (so the refusals above are not just a missing route)
      expect((await attach(landlord, lease, await uploadPdf(landlord))).status).toBe(201);
    });

    it('must belong to the same org and exist', async () => {
      const foreign = await uploadPdf(outsider);
      expect([400, 404]).toContain((await attach(landlord, lease, foreign)).status);
      expect([400, 404]).toContain((await attach(landlord, lease, MISSING)).status);
      expect(await count('documents')).toBe(0);
      // positive control: a legitimate attach still works (so the refusals above are not just a missing route)
      expect((await attach(landlord, lease, await uploadPdf(landlord))).status).toBe(201);
    });

    it('cannot be attached twice (409 CONFLICT), not even to another lease', async () => {
      const f = await uploadPdf(landlord);
      expect((await attach(landlord, lease, f)).status).toBe(201);
      const again = await attach(landlord, lease, f);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe(ErrorCode.CONFLICT);
      expect(await attach(landlord, lease2, f)).toMatchObject({ status: 409 });
      expect(await count('documents')).toBe(1);
    });

    it('concurrent attach of the same file: exactly one wins', async () => {
      const f = await uploadPdf(landlord);
      const rs = await Promise.all([attach(landlord, lease, f), attach(landlord, lease2, f)]);
      expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await count('documents')).toBe(1);
    });
  });

  describe('upload sniffing and limits (POST /files kind=document)', () => {
    it('201 for a real PDF and a real PNG', async () => {
      const pdf = await upload(landlord, PDF, 'a.pdf', 'application/pdf');
      expect(pdf.status).toBe(201);
      expect(pdf.body.data).toMatchObject({ kind: 'document', mime: 'application/pdf' });
      const png = await upload(tenant, PNG, 'id.png', 'image/png');
      expect(png.status).toBe(201);
      expect(png.body.data.mime).toBe('image/png');
    });

    it('415 for an executable named .pdf, and for text named .pdf (nothing stored)', async () => {
      const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(300, 1)]);
      for (const buf of [exe, Buffer.from('just some plain text pretending to be a pdf')]) {
        const res = await upload(landlord, buf, 'scan.pdf', 'application/pdf');
        expect(res.status).toBe(415);
        expect(res.body.error.code).toBe(ErrorCode.UNSUPPORTED_MEDIA_TYPE);
      }
      expect(await count('files')).toBe(0);
    });

    it('413 above 5 MB (nothing stored)', async () => {
      const big = Buffer.concat([PDF, Buffer.alloc(6 * MB)]);
      const res = await upload(landlord, big, 'big.pdf', 'application/pdf');
      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe(ErrorCode.PAYLOAD_TOO_LARGE);
      expect(await count('files')).toBe(0);
    });

    it('a caretaker cannot upload a document-kind file (403 or 404, nothing stored)', async () => {
      const res = await upload(caretaker, PDF, 'a.pdf', 'application/pdf');
      expect([403, 404]).toContain(res.status);
      expect(await count('files')).toBe(0);
    });
  });

  describe('GET /files/:id/url for a document file', () => {
    it('landlord and the lease tenant get a working signed url', async () => {
      const { fileId } = await makeDoc(landlord);
      for (const who of [landlord, tenant]) {
        const res = await who.agent.get(`/api/files/${fileId}/url`);
        expect(res.status).toBe(200);
        const served = await request(ctx.app).get(localPath(res.body.data.url));
        expect(served.status).toBe(200);
      }
    });

    it('another tenant, other org, caretaker and admin get 404 (admin 403 or 404)', async () => {
      const { fileId } = await makeDoc(landlord);
      expect((await tenant2.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
      expect((await outsider.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
      const c = await caretaker.agent.get(`/api/files/${fileId}/url`);
      expect(c.status).toBe(404);
      expect(c.body.error.code).toBe(ErrorCode.NOT_FOUND);
      expect([403, 404]).toContain((await admin.agent.get(`/api/files/${fileId}/url`)).status);
    });

    it('a not-yet-attached document file is visible only to its uploader', async () => {
      const fileId = await uploadPdf(tenant);
      expect((await tenant.agent.get(`/api/files/${fileId}/url`)).status).toBe(200);
      expect((await tenant2.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
      expect((await caretaker.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
    });

    it('url expires after 5 minutes (403)', async () => {
      const { fileId } = await makeDoc(landlord);
      const { url } = (await landlord.agent.get(`/api/files/${fileId}/url`)).body.data;
      const { clock } = await import('../../src/lib/clock');
      clock.set(new Date(clock.now().getTime() + 6 * 60_000));
      expect((await request(ctx.app).get(localPath(url))).status).toBe(403);
    });
  });

  describe('RLS: caretakers at SQL level (bm_app, app.role = caretaker)', () => {
    it('documents and files of kind document return 0 rows; the landlord context sees them', async () => {
      await makeDoc();
      const ctxRow = { orgId: org.id, userId: caretaker.userId, role: 'caretaker' as const };
      const docs = await asApp(ctxRow, (c) => c.query('select id from documents'));
      expect(docs.rowCount).toBe(0);
      const files = await asApp(ctxRow, (c) => c.query(`select id from files where kind = 'document'`));
      expect(files.rowCount).toBe(0);
      const asL = await asApp({ ...ctxRow, userId: landlord.userId, role: 'landlord' }, async (c) => ({
        d: (await c.query('select id from documents')).rowCount,
        f: (await c.query(`select id from files where kind = 'document'`)).rowCount,
      }));
      expect(asL).toEqual({ d: 1, f: 1 });
    });
  });

  // ── delete ─────────────────────────────────────────────────────────────────────────────────────
  describe('DELETE /documents/:id (landlord only)', () => {
    it('removes the document row, the file row and the stored object; the old signed url then 404s', async () => {
      const { id, fileId } = await makeDoc(tenant);
      const publicId = await publicIdOf(fileId);
      const { url } = (await landlord.agent.get(`/api/files/${fileId}/url`)).body.data;
      expect((await request(ctx.app).get(localPath(url))).status).toBe(200);
      await expect(storage.read(publicId)).resolves.toBeTruthy();

      const res = await landlord.agent.delete(`/api/documents/${id}`);
      expect([200, 204]).toContain(res.status);

      expect(await q(`select 1 from documents where id=$1`, [id])).toHaveLength(0);
      expect(await q(`select 1 from files where id=$1`, [fileId])).toHaveLength(0);
      await expect(storage.read(publicId)).rejects.toThrow();
      expect((await request(ctx.app).get(localPath(url))).status).toBe(404);
      expect((await landlord.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
      expect((await landlord.agent.delete(`/api/documents/${id}`)).status).toBe(404);
    });

    it('tenant (own document) 403; other tenant 404; caretaker 404; other org 404; admin refused; nothing deleted', async () => {
      const { id, fileId } = await makeDoc(tenant);
      const own = await tenant.agent.delete(`/api/documents/${id}`);
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe(ErrorCode.FORBIDDEN);
      expect((await tenant2.agent.delete(`/api/documents/${id}`)).status).toBe(404);
      expect((await caretaker.agent.delete(`/api/documents/${id}`)).status).toBe(404);
      expect((await outsider.agent.delete(`/api/documents/${id}`)).status).toBe(404);
      expect([403, 404]).toContain((await admin.agent.delete(`/api/documents/${id}`)).status);
      expect(await count('documents')).toBe(1);
      await expect(storage.read(await publicIdOf(fileId))).resolves.toBeTruthy();
    });

    it('missing id 404; 401 without a session', async () => {
      expect((await landlord.agent.delete(`/api/documents/${MISSING}`)).status).toBe(404);
      expect(
        (await request(ctx.app).delete(`/api/documents/${MISSING}`).set('Origin', ctx.env.APP_URL)).status,
      ).toBe(401);
    });
  });
});
