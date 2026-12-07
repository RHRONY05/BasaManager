import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';

if (existsSync('.env.test') && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile('.env.test');
}

// Opt-in specs, left out of the default run: @capture writes doc screenshots (CAPTURE_SCREENSHOTS=1); @visual compares
// screenshot baselines that only exist for the platform that made them, so it runs on request (`pnpm test:visual`).
const wantsVisual = process.argv.some((a) => a.includes('@visual'));
const skip = [process.env.CAPTURE_SCREENSHOTS ? '' : '@capture', wantsVisual ? '' : '@visual'].filter(
  Boolean,
);
const skipped = skip.length > 0 ? new RegExp(skip.join('|')) : undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  grepInvert: skipped,
  // Screenshot baselines are named per platform. VISUAL_PLATFORM=linux names them `-linux` even when the browser runs in
  // the Playwright Docker image driven from another OS (see PW_REMOTE_WS below).
  snapshotPathTemplate: `{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}-${process.env.VISUAL_PLATFORM ?? process.platform}{ext}`,
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    // PW_REMOTE_WS: run the browser in the Playwright Docker image (`playwright run-server`) while tests and servers stay local;
    // `<loopback>` lets that browser reach localhost:4173 on this machine. Used to make the Linux visual baselines.
    ...(process.env.PW_REMOTE_WS
      ? { connectOptions: { wsEndpoint: process.env.PW_REMOTE_WS, exposeNetwork: '<loopback>' } }
      : {}),
    baseURL: 'http://localhost:4173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'mobile',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 3,
      },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @bm/api start',
      url: 'http://localhost:4100/api/ready',
      reuseExistingServer: !process.env.CI,
      env: {
        PORT: process.env.E2E_API_PORT || '4100',
      },
    },
    {
      command: 'pnpm --filter @bm/web build --mode test && pnpm --filter @bm/web preview',
      url: 'http://localhost:4173',
      reuseExistingServer: !process.env.CI,
      env: {
        API_PROXY_TARGET: 'http://localhost:4100',
        E2E_WEB_PORT: '4173',
      },
    },
  ],
});
