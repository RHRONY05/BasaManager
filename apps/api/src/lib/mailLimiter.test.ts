import { describe, it, expect, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { createMailLimiter, unlimitedMail, MAIL_PER_RECIPIENT_LIMIT } from './mailLimiter';

function fakeRedis() {
  const store = new Map<string, number>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    set: vi.fn(async (key: string, value: number, _ex: string, seconds: number, _nx: string) => {
      if (store.has(key)) return null;
      store.set(key, value);
      ttl.set(key, seconds);
      return 'OK';
    }),
    incr: vi.fn(async (key: string) => {
      const n = (store.get(key) ?? 0) + 1;
      store.set(key, n);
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

  it('allows the mail when Redis fails', async () => {
    const redis = { set: vi.fn().mockRejectedValue(new Error('down')), incr: vi.fn() };
    expect(await createMailLimiter(redis as unknown as Redis).allow('a@test.local')).toBe(true);
  });

  it('unlimitedMail always allows', async () => {
    expect(await unlimitedMail.allow('a@test.local')).toBe(true);
  });
});
