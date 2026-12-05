import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import { createPrisma, type Db } from '../../src/config/db';
import { workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { runMonthlyStatements } from '../../../worker/src/jobs/monthlyStatements.js';
import { runRenderStatements } from '../../../worker/src/jobs/renderStatements.js';

describe('V14: statement download readiness (GET /api/files/:id/url)', () => {
  let ctx: TestCtx;
  let workerPrisma: Db;
  let org: Org;
  let bld: string;
  let landlord: Actor;
  let caretaker: Actor;
  let tenant: Actor;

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
    bld = await makeBuilding(org.id);
    landlord = await landlordOf(ctx, org);
    caretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [bld] });
    tenant = await actorIn(ctx, org.id, 'tenant');
  });

  it('review S4: a suspended org render stays pending and is rendered after reactivation', async () => {
    const queued = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    const fileId = queued.body.data.fileId as string;
    await q(`update organizations set status = 'suspended' where id = $1`, [org.id]);
    const run = () =>
      runRenderStatements(
        {
          prisma: workerPrisma,
          redis: {} as never,
          logger: pino({ level: 'silent' }),
          env: { APP_ENV: 'test', STORAGE_DRIVER: 'local' },
        },
        { emitter: null, renderPdf: async () => Buffer.from('%PDF-1.4 after-reactivation') },
      );

    expect(await run()).toEqual({ claimed: 0, rendered: 0, skipped: 0, failed: 0 });
    const [row] = await q<{ status: string; attempts: number }>(
      `select status, attempts from outbox where type = 'pdf.render'`,
    );
    expect(row).toMatchObject({ status: 'pending', attempts: 0 });
    expect(
      (await q<{ size_bytes: number }>(`select size_bytes from files where id = $1`, [fileId]))[0]!
        .size_bytes,
    ).toBe(0);

    await q(`update organizations set status = 'active' where id = $1`, [org.id]);
    expect(await run()).toEqual({ claimed: 1, rendered: 1, skipped: 0, failed: 0 });
    const ready = await landlord.agent.get(`/api/files/${fileId}/url`);
    expect(ready.status).toBe(200);
  });

  it('review round 2: a render that exhausts its attempts retires the placeholder so the file answers 404', async () => {
    const queued = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    const fileId = queued.body.data.fileId as string;
    expect((await landlord.agent.get(`/api/files/${fileId}/url`)).status).toBe(202);

    let clock = Date.now();
    for (let attempt = 1; attempt <= 5; attempt++) {
      clock += 24 * 60 * 60 * 1000; // past every backoff step
      const stats = await runRenderStatements(
        {
          prisma: workerPrisma,
          redis: {} as never,
          logger: pino({ level: 'silent' }),
          env: { APP_ENV: 'test', STORAGE_DRIVER: 'local' },
          now: () => new Date(clock),
        },
        {
          emitter: null,
          renderPdf: async () => {
            throw new Error('chromium crashed');
          },
        },
      );
      expect(stats).toMatchObject({ claimed: 1, failed: 1 });
      if (attempt < 5) {
        expect((await landlord.agent.get(`/api/files/${fileId}/url`)).status).toBe(202);
      }
    }

    const [row] = await q<{ status: string }>(`select status from outbox where type = 'pdf.render'`);
    expect(row!.status).toBe('failed');
    expect((await landlord.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
  });

  it('returns 202 rendering before the worker fills the file row and 200 signed URL afterward', async () => {
    const queued = await landlord.agent
      .post('/api/reports/statements')
      .send({ buildingId: bld, month: '2026-02' });
    expect(queued.status).toBe(202);
    const fileId = queued.body.data.fileId as string;

    // Before render: landlord receives 202 rendering; caretaker/tenant stay 404
    const pendingRes = await landlord.agent.get(`/api/files/${fileId}/url`);
    expect(pendingRes.status).toBe(202);
    expect(pendingRes.body.data).toEqual({ status: 'rendering' });

    expect((await caretaker.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);
    expect((await tenant.agent.get(`/api/files/${fileId}/url`)).status).toBe(404);

    // Run statement renderer worker against worker DB using real DB now (matching queued row)
    const pdfBytes = Buffer.from('%PDF-1.4\nstatement-bytes');
    const stats = await runRenderStatements(
      {
        prisma: workerPrisma,
        redis: {} as never,
        logger: pino({ level: 'silent' }),
        env: { APP_ENV: 'test', STORAGE_DRIVER: 'local' },
      },
      {
        emitter: null,
        renderPdf: async () => pdfBytes,
      },
    );
    expect(stats).toEqual({ claimed: 1, rendered: 1, skipped: 0, failed: 0 });

    // Verify worker updated size_bytes and sha256 on the rendered file row
    const rows = await q<{ size_bytes: number; sha256: string }>(
      `select size_bytes, sha256 from files where id = $1`,
      [fileId],
    );
    expect(rows[0]!.size_bytes).toBe(pdfBytes.length);
    expect(rows[0]!.sha256.length).toBe(64);

    // After render: landlord receives 200 signed URL and local download serves the PDF
    const readyRes = await landlord.agent.get(`/api/files/${fileId}/url`);
    expect(readyRes.status).toBe(200);
    expect(typeof readyRes.body.data.url).toBe('string');
    expect(typeof readyRes.body.data.expiresAt).toBe('string');

    const url = new URL(readyRes.body.data.url as string, 'http://localhost');
    const download = await request(ctx.app).get(url.pathname + url.search);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toMatch(/application\/pdf/);
    expect(Buffer.from(download.body).toString('utf8')).toBe('%PDF-1.4\nstatement-bytes');
  });

  it('claims and renders monthlyStatements-queued rows (uploaded_by null)', async () => {
    const queued = await runMonthlyStatements({
      prisma: workerPrisma,
      redis: {} as never,
      logger: pino({ level: 'silent' }),
      env: { APP_ENV: 'test', STORAGE_DRIVER: 'local' },
      now: () => new Date('2026-02-28T20:30:00.000Z'),
    });
    expect(queued.statementsQueued).toBe(1);

    const fileRow = (
      await q<{ id: string; uploaded_by: string | null }>(
        `select id, uploaded_by from files where kind = 'statement_pdf'`,
      )
    )[0]!;
    expect(fileRow.uploaded_by).toBeNull();
    expect((await landlord.agent.get(`/api/files/${fileRow.id}/url`)).status).toBe(202);

    const rendered = await runRenderStatements(
      {
        prisma: workerPrisma,
        redis: {} as never,
        logger: pino({ level: 'silent' }),
        env: { APP_ENV: 'test', STORAGE_DRIVER: 'local' },
        now: () => new Date('2026-03-01T06:00:00.000Z'),
      },
      {
        emitter: null,
        renderPdf: async () => Buffer.from('%PDF-1.4\nmonthly-statement'),
      },
    );
    expect(rendered).toEqual({ claimed: 1, rendered: 1, skipped: 0, failed: 0 });

    const readyRes = await landlord.agent.get(`/api/files/${fileRow.id}/url`);
    expect(readyRes.status).toBe(200);
    expect(typeof readyRes.body.data.url).toBe('string');
  });
});
