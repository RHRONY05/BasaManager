import { describe, it, expect } from 'vitest';
import { loadEnv } from './env';

/** V16 review #13: STORAGE_URL_SECRET must be a real-length secret on staging/prod, like JWT_SECRET. */
const live = (appEnv: string, storageSecret: string) => ({
  NODE_ENV: 'production',
  APP_ENV: appEnv,
  APP_URL: 'https://staging.example.test',
  DATABASE_URL: 'postgresql://bm_app:x@localhost:5432/basamanager',
  REDIS_URL: 'redis://:x@localhost:6379/0',
  COOKIE_SECURE: 'true',
  JWT_SECRET: 'live-only-jwt-secret-4f8a2c91d7e6b3a05c1d9e8f7a6b5c4d',
  STORAGE_URL_SECRET: storageSecret,
});

describe('STORAGE_URL_SECRET length on staging/prod', () => {
  it.each(['staging', 'prod'])('%s: 31 characters is refused, 32 is accepted', (appEnv) => {
    expect(() => loadEnv(live(appEnv, 'x'.repeat(31)))).toThrow(/STORAGE_URL_SECRET/);
    expect(loadEnv(live(appEnv, 'y'.repeat(32))).STORAGE_URL_SECRET).toBe('y'.repeat(32));
  });

  it('dev and test keep accepting a short value (local driver only)', () => {
    expect(loadEnv({ ...live('dev', 'short'), COOKIE_SECURE: 'false' }).STORAGE_URL_SECRET).toBe('short');
  });
});
