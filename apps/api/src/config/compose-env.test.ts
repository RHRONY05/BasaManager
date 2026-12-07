import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { loadEnv } from './env';

/**
 * V16 review #1: staging/prod refuse to start without their own JWT_SECRET / STORAGE_URL_SECRET (env.ts).
 * The api and the worker both call loadEnv, so each service's `environment:` block in
 * infra/compose.server.yml must pass loadEnv with APP_ENV=staging, or that container crash-loops on deploy.
 */
const composePath = fileURLToPath(new URL('../../../../infra/compose.server.yml', import.meta.url));

/** The variables the VPS `.env` provides (fake, realistic values; never the dev defaults). */
const vpsEnv: Record<string, string> = {
  APP_ENV: 'staging',
  APP_URL: 'https://staging.example.test',
  POSTGRES_DB: 'basamanager',
  BM_APP_PASSWORD: 'app-password-0123456789',
  BM_WORKER_PASSWORD: 'worker-password-0123456789',
  REDIS_PASSWORD: 'redis-password-0123456789',
  JWT_SECRET: 'staging-jwt-secret-4f8a2c91d7e6b3a05c1d9e8f7a6b5c4d',
  STORAGE_URL_SECRET: 'staging-storage-secret-91c3e5a7b9d1f3a5c7e9b1d3f5a7c9e1',
  STORAGE_FOLDER: 'basamanager/staging',
  IMAGE_TAG: 'abc1234',
  ENV_NAME: 'staging',
};

/** Reads `services.<name>.environment` (a flat `KEY: value` map) without a YAML dependency. */
function serviceEnvironment(yamlText: string, service: string): Record<string, string> {
  const lines = yamlText.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${service}:`);
  if (start < 0) throw new Error(`service ${service} not found`);
  const envLine = lines.findIndex((l, i) => i > start && l === '    environment:');
  const nextService = lines.findIndex((l, i) => i > start && /^ {2}[a-z][\w-]*:/.test(l));
  if (envLine < 0 || (nextService > 0 && envLine > nextService)) {
    throw new Error(`service ${service} has no environment block`);
  }
  const out: Record<string, string> = {};
  for (let i = envLine + 1; i < lines.length; i++) {
    if (/^\s*#/.test(lines[i]!)) continue; // YAML comment inside the block
    const m = /^ {6}([A-Z0-9_]+):\s*(.*)$/.exec(lines[i]!);
    if (!m) break;
    out[m[1]!] = m[2]!.replace(/^'(.*)'$/, '$1');
  }
  return out;
}

/** Docker Compose interpolation for `${X}`, `${X:-default}`, `${X:?}`. */
function interpolate(value: string): string {
  return value.replace(
    /\$\{([A-Z0-9_]+)(?::([-?])([^}]*))?\}/g,
    (_all, name: string, op?: string, arg?: string) => {
      const v = vpsEnv[name];
      if (op === '?' && !v) throw new Error(`compose refuses: ${name} is required`);
      if (op === '-' && !v) return arg ?? '';
      return v ?? '';
    },
  );
}

describe('infra/compose.server.yml environment blocks pass loadEnv on staging (V16 review #1)', () => {
  const yamlText = readFileSync(composePath, 'utf8');

  it.each(['api', 'worker'])('%s', (service) => {
    const raw = serviceEnvironment(yamlText, service);
    const env = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, interpolate(v)]));
    const parsed = loadEnv(env);
    expect(parsed.APP_ENV).toBe('staging');
    expect(parsed.JWT_SECRET).toBe(vpsEnv.JWT_SECRET);
    expect(parsed.STORAGE_URL_SECRET).toBe(vpsEnv.STORAGE_URL_SECRET);
  });
});
