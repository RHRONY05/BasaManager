// Runs the opt-in @visual Playwright spec. VISUAL=1 tells playwright.config.ts not to skip it (works on every OS).
import { spawnSync } from 'node:child_process';

const result = spawnSync(
  'pnpm',
  ['exec', 'playwright', 'test', '--grep', '@visual', ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, VISUAL: '1' },
  },
);
process.exit(result.status ?? 1);
