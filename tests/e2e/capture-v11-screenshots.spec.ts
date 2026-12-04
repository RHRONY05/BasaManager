import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

test.describe('V11 Visual Evidence Capture @capture', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('captures screenshots for V11 notifications, bell popover, account preferences, and tenant push card', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const HASHED_PW =
      '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

    const landlord = await createVerifiedLandlord();
    const tenantEmail = uniqueEmail('tenant-v11-shot');
    let billId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      const orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [tenantUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Nusrat Jahan', now()) returning id`,
        [tenantEmail, HASHED_PW],
      );
      const {
        rows: [tenantMembership],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tenantUser['id']],
      );

      const {
        rows: [buildingRow],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Shanti Neer', 'House 12, Road 3', 'Nasirabad', 'Chattogram', 900, 1, 10, 2) returning id`,
        [orgId],
      );
      const buildingId = String(buildingRow['id']);

      const {
        rows: [unitRow],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1800000, 'none') returning id`,
        [orgId, buildingId],
      );
      const unitId = String(unitRow['id']);

      const {
        rows: [leaseRow],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-10-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, unitId, landlordUserId],
      );
      const leaseId = String(leaseRow['id']);

      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, leaseId, tenantMembership['id']],
      );

      const {
        rows: [billRow],
      } = await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, needs_reading)
         values ($1, $2, '2026-11-01', '2026-11-10', 'issued', 1800000, 0, false) returning id`,
        [orgId, leaseId],
      );
      billId = String(billRow['id']);

      await db.query(
        `insert into outbox (org_id, type, payload, status)
         values ($1, 'bill.issued', $2::jsonb, 'pending')`,
        [orgId, JSON.stringify({ billId, leaseId, orgId })],
      );
    });

    const workerScript = [
      "import pino from 'pino';",
      "import { createPrisma } from '@bm/api/config/db';",
      "import { createRedis } from '@bm/api/config/redis';",
      "import { runDeliverOutbox } from './src/jobs/deliverOutbox.js';",
      'const prisma = createPrisma(process.env.DATABASE_WORKER_URL || process.env.DATABASE_URL);',
      'const redis = createRedis(process.env.REDIS_URL);',
      "const logger = pino({ level: 'silent' });",
      'try {',
      '  await runDeliverOutbox({',
      '    prisma, redis, logger,',
      "    env: { APP_ENV: 'test', APP_URL: 'http://localhost:4173' },",
      '  }, { emailSender: { sendMail: async () => ({}) }, pushSender: { sendNotification: async () => ({ statusCode: 201 }) } });',
      '} finally {',
      '  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);',
      '}',
    ].join(' ');
    execFileSync('node', ['--import', 'tsx', '--input-type=module', '-e', workerScript], {
      cwd: 'apps/worker',
      env: process.env,
      stdio: 'pipe',
    });

    const outDir = path.resolve(process.cwd(), 'docs/public/screenshots/notifications');
    fs.mkdirSync(outDir, { recursive: true });

    const snap = async (p: Page, name: string, width: number, height: number, scheme: 'light' | 'dark') => {
      await p.setViewportSize({ width, height });
      await p.emulateMedia({ colorScheme: scheme });
      await p.waitForTimeout(250);
      await p.screenshot({ path: path.join(outDir, `${name}-${width}-${scheme}.png`), fullPage: false });
    };

    await uiLogin(page, tenantEmail, 'Correct-Horse-9-battery', /\/t$/);
    await expect(page.getByTestId('notification-bell-count')).toHaveText('1', { timeout: 5000 });
    await snap(page, 'tenant-home-push', 1440, 900, 'light');
    await snap(page, 'tenant-home-push', 390, 844, 'light');
    await snap(page, 'tenant-home-push', 390, 844, 'dark');

    await page.getByTestId('notification-bell-button').click();
    await expect(page.getByTestId('notification-bell-popover')).toBeVisible();
    await snap(page, 'bell-popover', 1440, 900, 'light');
    await snap(page, 'bell-popover', 390, 844, 'dark');

    await page.goto('/notifications');
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await snap(page, 'notifications-page', 1440, 900, 'light');
    await snap(page, 'notifications-page', 390, 844, 'light');
    await snap(page, 'notifications-page', 390, 844, 'dark');

    await page.goto('/account#notifications');
    await page.locator('#notifications').scrollIntoViewIfNeeded();
    await snap(page, 'account-notifications', 1440, 900, 'light');
    await snap(page, 'account-notifications', 390, 844, 'light');
    await snap(page, 'account-notifications', 360, 844, 'dark');
  });
});
