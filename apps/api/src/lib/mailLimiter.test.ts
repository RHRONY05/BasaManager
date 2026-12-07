import { describe, it, expect, vi } from 'vitest';
import type { Redis } from 'ioredis';
import {
  createMailLimiter,
  createLockAlertLimiter,
  unlimitedMail,
  MAIL_PER_RECIPIENT_LIMIT,
} from './mailLimiter';

/** Runs the limiter's Lua script semantics (INCR, EXPIRE on the first hit) in memory. */
function fakeRedis() {
  const store = new Map<string, number>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    eval: vi.fn(async (script: string, numKeys: number, key: string, seconds: number) => {
      expect(numKeys).toBe(1);
      expect(script).toMatch(/INCR/);
      const n = (store.get(key) ?? 0) + 1;
      store.set(key, n);
      if (n === 1) ttl.set(key, Number(seconds));
      return n;
    }),
  };
}

describe('mailLimiter', () => {
  it('allows 3 mails per address, then refuses; keys by a hash, case-insensitive, with a 1 h window', async () => {
    const redis = fakeRedis();
    const limiter = createMailLimiter(redis as unknown as Redis);
    const results: boolean[] = [];
    for (let i = 0; i < MAIL_PER_RECIPIENT_LIMIT + 1; i++) {
      results.push(await limiter.allow(i % 2 ? 'Someone@Test.local ' : 'someone@test.local'));
    }
    expect(results).toEqual([true, true, true, false]);
    const [key] = [...redis.store.keys()];
    expect(redis.store.size).toBe(1);
    expect(key).toMatch(/^rl:mail:[0-9a-f]{64}$/);
    expect(key).not.toContain('someone');
    expect(redis.ttl.get(key!)).toBe(3600);
    expect(await limiter.allow('other@test.local')).toBe(true);
  });

  it('counter and TTL are set in one Redis call (atomic script)', async () => {
    const redis = fakeRedis();
    await createMailLimiter(redis as unknown as Redis).allow('a@test.local');
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it('the lock-alert budget is separate (rl:mail:alert:, 1 per hour) and does not touch the mail budget', async () => {
    const redis = fakeRedis();
    const alerts = createLockAlertLimiter(redis as unknown as Redis);
    expect(await alerts.allow('a@test.local')).toBe(true);
    expect(await alerts.allow('a@test.local')).toBe(false);
    const keys = [...redis.store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^rl:mail:alert:[0-9a-f]{64}$/);
    expect(await createMailLimiter(redis as unknown as Redis).allow('a@test.local')).toBe(true);
  });

  it('allows the mail when Redis fails', async () => {
    const redis = { eval: vi.fn().mockRejectedValue(new Error('down')) };
    expect(await createMailLimiter(redis as unknown as Redis).allow('a@test.local')).toBe(true);
  });

  it('unlimitedMail always allows', async () => {
    expect(await unlimitedMail.allow('a@test.local')).toBe(true);
  });
});
