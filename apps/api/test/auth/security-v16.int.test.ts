import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { q } from '../helpers/pg';
import {
  buildTestApp,
  resetAll,
  newAgent,
  insertUser,
  insertInvitation,
  loginAs,
  latestMailTo,
  mailCount,
  uniqEmail,
  PASSWORD,
  type TestCtx,
} from '../helpers/auth';
import { makeOrg } from '../helpers/factories';

/**
 * V16 hardening (.agent/briefs/V16-security.md): L1 lock alert mail, L3 change-password lockout, L4 password
 * length cap, M1 per-recipient mail limiter. Written before the implementation.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LONG = 'Correct-Horse-9-' + 'x'.repeat(241); // 257 chars, passes the strength rules
const MAX = 'Correct-Horse-9-' + 'x'.repeat(240); // exactly 256 chars

describe('V16 auth hardening', () => {
  let ctx: TestCtx;
  beforeAll(() => {
    ctx = buildTestApp();
  });
  afterAll(() => ctx.close());
  beforeEach(() => resetAll(ctx));

  const login = (email: string, password: string) =>
    newAgent(ctx).post('/api/auth/login').send({ email, password });

  describe('L1: first lock sends the security-alert email', () => {
    it('locking the account mails the owner once; further attempts during the lock send nothing more', async () => {
      const u = await insertUser();
      for (let i = 0; i < 5; i++) await login(u.email, 'Wrong-password-1');

      const mail = await latestMailTo(u.email, { subject: /security alert/i, timeoutMs: 8000 });
      expect(`${mail.text}\n${mail.html}`).toMatch(/lock/i); // says the account was locked, not "session reuse"

      await login(u.email, 'Wrong-password-1');
      await login(u.email, u.password);
      await sleep(1000);
      expect(await mailCount(u.email, /security alert/i)).toBe(1);
    });

    it('4 wrong passwords (no lock) send no alert', async () => {
      const u = await insertUser();
      for (let i = 0; i < 4; i++) await login(u.email, 'Wrong-password-1');
      await sleep(800);
      expect(await mailCount(u.email, /security alert/i)).toBe(0);
    });
  });

  describe('L3: POST /me/change-password lockout and rate limit', () => {
    it('5 wrong current passwords lock the account (401 each, never 423); the correct one is then refused too and nothing changes', async () => {
      const u = await insertUser();
      const agent = await loginAs(newAgent(ctx), u.email, u.password);
      const before = (
        await q<{ password_hash: string }>(`select password_hash from users where id=$1`, [u.id])
      )[0]!.password_hash;

      for (let i = 0; i < 5; i++) {
        const r = await agent
          .post('/api/me/change-password')
          .send({ currentPassword: 'Not-my-password-1', newPassword: 'Brand-New-Passw0rd-77' });
        expect(r.status).toBe(401);
        expect(r.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);
      }
      const row = (
        await q<{ locked_until: Date | null; failed_login_count: number }>(
          `select locked_until, failed_login_count from users where id=$1`,
          [u.id],
        )
      )[0]!;
      expect(row.failed_login_count).toBeGreaterThanOrEqual(5);
      expect(row.locked_until).not.toBeNull();

      const correct = await agent
        .post('/api/me/change-password')
        .send({ currentPassword: u.password, newPassword: 'Brand-New-Passw0rd-77' });
      expect(correct.status).toBe(401);
      expect(correct.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);

      const after = (
        await q<{ password_hash: string }>(`select password_hash from users where id=$1`, [u.id])
      )[0]!.password_hash;
      expect(after).toBe(before);
      // the lock is the same lock login uses
      expect((await login(u.email, u.password)).status).toBe(401);
    });

    it('is rate limited per IP (authSensitive: 30/min) with 429 RATE_LIMITED [regression: limiter already mounted]', async () => {
      const u = await insertUser();
      const agent = await loginAs(newAgent(ctx), u.email, u.password);
      let limited: { status: number; body: { error?: { code: string } } } | undefined;
      for (let i = 0; i < 40 && !limited; i++) {
        const r = await agent
          .post('/api/me/change-password')
          .send({ currentPassword: 'Not-my-password-1', newPassword: 'Brand-New-Passw0rd-77' });
        if (r.status === 429) limited = r;
      }
      expect(limited).toBeDefined();
      expect(limited!.body.error!.code).toBe(ErrorCode.RATE_LIMITED);
    });
  });

  describe('L4: password fields are capped at 256 characters', () => {
    const expect400 = (res: { status: number; body: { error: { code: string } } }) => {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    };

    it('signup rejects 257 chars and creates nothing', async () => {
      const email = uniqEmail();
      expect400(
        await newAgent(ctx)
          .post('/api/auth/signup')
          .send({ email, password: LONG, fullName: 'Rahim', orgName: 'Rahim Homes' }),
      );
      expect(await q(`select 1 from users where email=$1`, [email])).toHaveLength(0);
    });

    it('login rejects 257 chars with 400 (not 401), but exactly 256 is a normal wrong-password 401', async () => {
      const u = await insertUser();
      expect400(await login(u.email, LONG));
      expect((await login(u.email, MAX)).status).toBe(401);
    });

    it('reset-password rejects 257 chars as VALIDATION_FAILED (checked before the token)', async () => {
      expect400(
        await newAgent(ctx)
          .post('/api/auth/reset-password')
          .send({ token: 'z'.repeat(43), password: LONG }),
      );
    });

    it('change-password rejects 257 chars in currentPassword and in newPassword', async () => {
      const u = await insertUser();
      const agent = await loginAs(newAgent(ctx), u.email, u.password);
      expect400(
        await agent.post('/api/me/change-password').send({ currentPassword: LONG, newPassword: MAX }),
      );
      expect400(
        await agent.post('/api/me/change-password').send({ currentPassword: u.password, newPassword: LONG }),
      );
    });

    it('delete-account rejects a 257 char password', async () => {
      const u = await insertUser();
      const agent = await loginAs(newAgent(ctx), u.email, u.password);
      expect400(await agent.delete('/api/me').send({ password: LONG, confirmation: 'DELETE' }));
      expect(await q(`select 1 from users where id=$1 and deleted_at is null`, [u.id])).toHaveLength(1);
    });

    it('invite accept rejects a 257 char password', async () => {
      const org = await makeOrg();
      const email = uniqEmail('tenant');
      const { token } = await insertInvitation({ orgId: org.id, invitedBy: org.landlordUserId, email });
      expect400(
        await newAgent(ctx).post(`/api/invites/${token}/accept`).send({ password: LONG, fullName: 'Nusrat' }),
      );
    });
  });

  describe('M1: per-recipient mail limiter (3 mails per address per hour, response unchanged)', () => {
    it('forgot-password: the 4th request for the same address returns the same answer but sends no mail', async () => {
      const u = await insertUser();
      const bodies: unknown[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await newAgent(ctx).post('/api/auth/forgot-password').send({ email: u.email });
        expect(r.status).toBe(200);
        bodies.push(r.body);
      }
      expect(bodies[3]).toEqual(bodies[0]);

      await latestMailTo(u.email, { subject: /reset/i, minCount: 3, timeoutMs: 8000 });
      await sleep(1200);
      expect(await mailCount(u.email, /reset/i)).toBe(3);
    });

    it('is keyed by recipient: another address is unaffected', async () => {
      const a = await insertUser();
      const b = await insertUser();
      for (let i = 0; i < 4; i++)
        await newAgent(ctx).post('/api/auth/forgot-password').send({ email: a.email });
      await newAgent(ctx).post('/api/auth/forgot-password').send({ email: b.email });
      await latestMailTo(b.email, { subject: /reset/i, timeoutMs: 8000 });
      expect(await mailCount(b.email, /reset/i)).toBe(1);
    });

    it('signup + 2 resend-verification already use the 3 mails; the 3rd resend (allowed by the per-user limiter) sends none', async () => {
      const agent = newAgent(ctx);
      const email = uniqEmail('owner');
      const su = await agent
        .post('/api/auth/signup')
        .send({ email, password: PASSWORD, fullName: 'Rahim Uddin', orgName: 'Rahim Properties' });
      expect(su.status).toBeLessThan(300);
      const csrf = (
        agent as unknown as { jar: { getCookies: (a: object) => { name: string; value: string }[] } }
      ).jar
        .getCookies({ domain: '127.0.0.1', path: '/', secure: true, script: false })
        .find((c) => c.name === 'bm_csrf')!.value;
      agent.set('X-CSRF-Token', csrf);

      const statuses: number[] = [];
      for (let i = 0; i < 3; i++)
        statuses.push((await agent.post('/api/auth/resend-verification').send({})).status);
      expect(new Set(statuses).size).toBe(1); // same answer every time, including the silent skip
      expect(statuses[0]).toBeLessThan(300);

      await latestMailTo(email, { subject: /verify/i, minCount: 3, timeoutMs: 8000 });
      await sleep(1200);
      expect(await mailCount(email, /verify/i)).toBe(3);
    });
  });
});
