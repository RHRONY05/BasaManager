import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import {
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

function currentDhakaMonth(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .slice(0, 7);
}

function runStatementWorkerSync(): void {
  const workerScript = [
    "import pino from 'pino';",
    "import { createPrisma } from '@bm/api/config/db';",
    "import { createRedis } from '@bm/api/config/redis';",
    "import { runRenderStatements } from './src/jobs/renderStatements.js';",
    'const prisma = createPrisma(process.env.DATABASE_WORKER_URL || process.env.DATABASE_URL);',
    'const redis = createRedis(process.env.REDIS_URL);',
    "const logger = pino({ level: 'silent' });",
    'try {',
    '  for (let i = 0; i < 10; i++) {',
    '    const stats = await runRenderStatements(',
    '      { prisma, redis, logger, env: process.env },',
    '      { renderPdf: async () => Buffer.from("%PDF-1.4\\n%e2e statement\\n%%EOF") },',
    '    );',
    '    if (stats.claimed === 0) break;',
    '  }',
    '} finally {',
    '  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);',
    '}',
  ].join(' ');
  execFileSync('node', ['--import', 'tsx', '--input-type=module', '-e', workerScript], {
    cwd: 'apps/worker',
    // STORAGE_LOCAL_DIR is relative, so the worker (cwd apps/worker) would write PDFs to a
    // different folder than the API (cwd apps/api, started by Playwright) serves from.
    // Point the worker at the API's folder.
    env: {
      ...process.env,
      STORAGE_LOCAL_DIR: path.resolve(
        process.cwd(),
        'apps/api',
        process.env['STORAGE_LOCAL_DIR'] ?? '.data/test-uploads',
      ),
    },
    stdio: 'pipe',
  });
}

test.describe('Reports & Statements (V14)', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('landlord generates building monthly statement and lease date-range statement and downloads PDFs', async ({
    page,
  }) => {
    const landlord = await createVerifiedLandlord({ orgName: 'Meghna Estates' });
    const tenantEmail = uniqueEmail('tenant-rep');
    const month = currentDhakaMonth();

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      if (!orgRow) throw new Error('Landlord org not found');
      const orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [tUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Tariq Tenant', now()) returning id`,
        [tenantEmail, HASHED_PW],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tUser['id']],
      );
      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Surma Heights', 'Road 5, Dhanmondi', 'Dhanmondi', 'Dhaka', 900, 1, 10, 5) returning id`,
        [orgId],
      );
      const {
        rows: [unit],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '2A', 2, 'family_flat', 1800000, 'none') returning id`,
        [orgId, bld['id']],
      );
      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, unit['id'], landlordUserId],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, lease['id'], tMem['id']],
      );
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, $3, $4, 'issued', 1800000, 0, now(), $5)`,
        [orgId, lease['id'], `${month}-01`, `${month}-10`, landlordUserId],
      );
    });

    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await page.goto('/l/reports');
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();

    // 1. Building statement -> Rendering... -> worker renders -> Download PDF
    await page.locator('#report-building-month').fill(month);
    await page.getByTestId('generate-building-statement').click();
    await expect(page.getByTestId('building-statement-status')).toContainText(/Rendering/i);

    runStatementWorkerSync();

    const buildingDownload = page.getByTestId('download-building-statement');
    await expect(buildingDownload).toBeVisible({ timeout: 8000 });
    const buildingHref = await buildingDownload.getAttribute('href');
    expect(buildingHref).toBeTruthy();
    const buildingPdfRes = await page.request.get(buildingHref!);
    expect(buildingPdfRes.status()).toBe(200);
    expect((await buildingPdfRes.body()).toString('utf8')).toContain('%PDF-1.4');

    // 2. Lease statement -> Rendering... -> worker renders -> Download PDF
    await page.locator('#report-lease-from').fill(`${month}-01`);
    await page.locator('#report-lease-to').fill(`${month}-28`);
    await page.getByTestId('generate-lease-statement').click();
    await expect(page.getByTestId('lease-statement-status')).toContainText(/Rendering/i);

    runStatementWorkerSync();

    const leaseDownload = page.getByTestId('download-lease-statement');
    await expect(leaseDownload).toBeVisible({ timeout: 8000 });
    const leaseHref = await leaseDownload.getAttribute('href');
    expect(leaseHref).toBeTruthy();
    const leasePdfRes = await page.request.get(leaseHref!);
    expect(leasePdfRes.status()).toBe(200);
    expect((await leasePdfRes.body()).toString('utf8')).toContain('%PDF-1.4');
  });
});
