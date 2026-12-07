import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import {
  buildTestApp,
  resetAll,
  newAgent,
  insertUser,
  loginAs,
  latestMailTo,
  mailCount,
  type TestCtx,
} from '../helpers/auth';

/**
 * V16 follow-up: DELETE /me checks the password through the same lockout as login and change-password, and
 * the lock alert mail goes through the per-recipient mail limiter (3 per address per hour).
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('V16: DELETE /me lockout and lock-alert mail limit', () => {
  let ctx: TestCtx;
  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(() => resetAll(ctx));

  it('5 wrong passwords lock the account (401 each); the right one is then refused and nothing is deleted', async () => {
    const u = await insertUser();
    const agent = await loginAs(newAgent(ctx), u.email, u.password);
    for (let i = 0; i < 5; i++) {
      const r = await agent.delete('/api/me').send({ password: 'Not-my-password-1', confirmation: 'DELETE' });
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
    }
    const row = (
      await q<{ locked_until: Date | null; failed_login_count: number }>(
        `select locked_until, failed_login_count from users where id = $1`,
        [u.id],
      )
    )[0]!;
    expect(row.failed_login_count).toBeGreaterThanOrEqual(5);
    expect(row.locked_until).not.toBeNull();

    const correct = await agent.delete('/api/me').send({ password: u.password, confirmation: 'DELETE' });
    expect(correct.status).toBe(401);
    expect(correct.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
    expect(await q(`select 1 from users where id = $1 and deleted_at is null`, [u.id])).toHaveLength(1);
    // the same lock as login
    expect(
      (await newAgent(ctx).post('/api/auth/login').send({ email: u.email, password: u.password })).status,
    ).toBe(401);
  });

  it('is rate limited per IP (authSensitive) with 429 RATE_LIMITED', async () => {
    const u = await insertUser();
    const agent = await loginAs(newAgent(ctx), u.email, u.password);
    let limited: { status: number; body: { error?: { code: string } } } | undefined;
    for (let i = 0; i < 40 && !limited; i++) {
      const r = await agent.delete('/api/me').send({ password: 'Not-my-password-1', confirmation: 'DELETE' });
      if (r.status === 429) limited = r;
    }
    expect(limited).toBeDefined();
    expect(limited!.body.error!.code).toBe(ErrorCode.RATE_LIMITED);
  });

  it('the lock alert is skipped silently when the address already got 3 mails this hour (lock still applies)', async () => {
    const u = await insertUser();
    for (let i = 0; i < 3; i++)
      await newAgent(ctx).post('/api/auth/forgot-password').send({ email: u.email });
    await latestMailTo(u.email, { subject: /reset/i, minCount: 3, timeoutMs: 8000 });

    for (let i = 0; i < 5; i++) {
      const r = await newAgent(ctx)
        .post('/api/auth/login')
        .send({ email: u.email, password: 'Wrong-password-1' });
      expect(r.status).toBe(401);
    }
    await sleep(1000);
    expect(await mailCount(u.email, /security alert/i)).toBe(0);
    const row = (
      await q<{ locked_until: Date | null }>(`select locked_until from users where id = $1`, [u.id])
    )[0]!;
    expect(row.locked_until).not.toBeNull();
  });
});
