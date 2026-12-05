import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { buildTestApp, resetAll, type TestCtx } from '../helpers/auth';
import { makeOrg, type Org } from '../helpers/factories';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { UPLOAD_LIMIT } from '../../src/middleware/rateLimit';

/**
 * Issue #37: POST /files has a per-user upload limiter (UPLOAD_LIMIT per 10 minutes, Redis-backed) on top of the
 * general per-IP limiter. Every request counts (also rejected ones), so the requests here carry no file.
 */
describe('POST /files per-user upload limit (#37)', () => {
  let ctx: TestCtx;
  let org: Org;
  let landlord: Actor;
  let tenant: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());

  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    landlord = await landlordOf(ctx, org);
    tenant = await actorIn(ctx, org.id, 'tenant');
  });

  const post = (a: Actor) => a.agent.post('/api/files').field('kind', 'document');

  it(`allows ${UPLOAD_LIMIT} upload requests per user, then answers 429 RATE_LIMITED; other users are unaffected`, async () => {
    for (let i = 0; i < UPLOAD_LIMIT; i++) {
      expect((await post(tenant)).status).not.toBe(429);
    }
    const limited = await post(tenant);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe(ErrorCode.RATE_LIMITED);

    expect((await post(landlord)).status).not.toBe(429);
    expect((await tenant.agent.get('/api/maintenance')).status).toBe(200);
  });
});
