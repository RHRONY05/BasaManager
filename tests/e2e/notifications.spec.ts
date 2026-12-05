import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  waitForMail,
  withOwnerDb,
} from '../helpers/e2e-auth';

test.beforeEach(async () => {
  await clearRateLimits();
});

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

test.describe('Notifications, Outbox, Real-time Bell & Preferences (V11)', () => {
  test('bill issued -> worker delivers outbox -> live bell updates without reload -> email in Mailpit -> preferences persist', async ({
    page,
    browser,
  }) => {
    test.setTimeout(60_000);
    const landlord = await createVerifiedLandlord();
    const tenantEmail = uniqueEmail('tenant-v11');

    let orgId = '';
    let landlordUserId = '';
    let billId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      if (!orgRow) throw new Error('Landlord org not found');
      orgId = String(orgRow['org_id']);
      landlordUserId = String(orgRow['user_id']);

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
         values ($1, $2, '2026-11-01', '2026-11-10', 'draft', 1800000, 0, false) returning id`,
        [orgId, leaseId],
      );
      billId = String(billRow['id']);

      await db.query(
        `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha, meta)
         values ($1, $2, 'rent', 'Monthly Rent', 1800000, '{}')`,
        [orgId, billId],
      );
    });

    // 1. Tenant signs in in a separate context and stays on /t watching the bell (0 unread initially)
    const tenantContext = await browser.newContext();
    const tenantPage = await tenantContext.newPage();
    try {
      const wsReady = tenantPage.waitForEvent('websocket', {
        predicate: (ws) => ws.url().includes('/socket.io'),
        timeout: 10_000,
      });
      await uiLogin(tenantPage, tenantEmail, 'Correct-Horse-9-battery', /\/t$/);
      const bellBtn = tenantPage.getByTestId('notification-bell-button');
      await expect(bellBtn).toBeVisible();
      await expect(tenantPage.getByTestId('notification-bell-count')).toHaveCount(0);

      // Ensure lazy Socket.io handshake completes and server joins user:<id> room
      await wsReady;
      await tenantPage.waitForTimeout(250);

      // 2. Landlord issues the draft bill via UI
      await uiLogin(page, landlord.email, landlord.password, /\/l$/);
      await page.goto(`/l/bills/${billId}`);
      await expect(page.getByRole('button', { name: 'Issue bill' })).toBeVisible();
      await page.getByRole('button', { name: 'Issue bill' }).click();
      await expect(page.getByText('Issued', { exact: true }).first()).toBeVisible();

      // 3. Execute worker outbox delivery against test DB + Redis + Mailpit
      const workerScript = [
        "import pino from 'pino';",
        "import { createPrisma } from '@bm/api/config/db';",
        "import { createRedis } from '@bm/api/config/redis';",
        "import { runDeliverOutbox } from './src/jobs/deliverOutbox.js';",
        'const prisma = createPrisma(process.env.DATABASE_WORKER_URL || process.env.DATABASE_URL);',
        'const redis = createRedis(process.env.REDIS_URL);',
        "const logger = pino({ level: 'silent' });",
        'try {',
        '  for (let i = 0; i < 25; i++) {',
        '    const stats = await runDeliverOutbox({',
        '      prisma, redis, logger,',
        '      env: {',
        "        APP_ENV: 'test',",
        "        APP_URL: process.env.APP_URL || 'http://localhost:4173',",
        "        SMTP_URL: process.env.SMTP_URL || 'smtp://localhost:1026',",
        "        MAIL_FROM: process.env.MAIL_FROM || 'BasaManager <no-reply@notify.basamanager.rhrony05.me>',",
        '      },',
        '    }, { pushSender: { sendNotification: async () => ({ statusCode: 201 }) } });',
        '    if (stats.claimed === 0) break;',
        '  }',
        '} finally {',
        '  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);',
        '}',
      ].join(' ');
      execFileSync('node', ['--import', 'tsx', '--input-type=module', '-e', workerScript], {
        cwd: 'apps/worker',
        env: process.env,
        stdio: 'pipe',
      });

      // 4. Tenant's open tab updates NotificationBell unread count LIVE without reloading!
      await expect(tenantPage.getByTestId('notification-bell-count')).toHaveText('1', { timeout: 8000 });

      // 5. Mailpit received the rendered React Email for bill.issued
      const mailBody = await waitForMail(tenantEmail, /bill/i, 10_000);
      expect(mailBody).toContain('18,000');

      // 6. Tenant opens bell popover, clicks "View all", navigates to /notifications, and clicks notification -> bill detail
      await bellBtn.click();
      await expect(tenantPage.getByTestId('notification-bell-popover')).toBeVisible();
      await expect(
        tenantPage.getByTestId('notification-bell-popover').getByText(/bill/i).first(),
      ).toBeVisible();

      await tenantPage
        .getByTestId('notification-bell-popover')
        .getByRole('link', { name: 'View all', exact: true })
        .click();
      await expect(tenantPage).toHaveURL(/\/notifications$/);
      await expect(tenantPage.getByRole('heading', { name: 'Notifications' })).toBeVisible();

      const row = tenantPage.locator('[data-testid^="notification-row-"]').first();
      await expect(row).toBeVisible();
      // The click must really mark it read on the server (a 500 here was hidden by the optimistic count).
      const markReadResponse = tenantPage.waitForResponse(
        (r) => /\/api\/notifications\/[^/]+\/read$/.test(r.url()) && r.request().method() === 'POST',
      );
      await row.click();
      expect((await markReadResponse).status()).toBe(200);

      await expect(tenantPage).toHaveURL(new RegExp(`/t/bills/${billId}$`));
      await expect(tenantPage.getByTestId('notification-bell-count')).toHaveCount(0, { timeout: 5000 });

      // 7. Tenant visits /account#notifications, toggles a preference, reloads to verify persistence, and checks locked rows
      await tenantPage.goto('/account#notifications');
      await expect(tenantPage.locator('#notifications')).toBeVisible();

      const billIssuedEmailSwitch = tenantPage
        .getByRole('switch', { name: 'Bill issued, Email' })
        .filter({ visible: true })
        .first();
      await expect(billIssuedEmailSwitch).toHaveAttribute('aria-checked', 'true');
      await billIssuedEmailSwitch.click();
      await expect(billIssuedEmailSwitch).toHaveAttribute('aria-checked', 'false');

      await tenantPage.reload();
      await expect(
        tenantPage.getByRole('switch', { name: 'Bill issued, Email' }).filter({ visible: true }).first(),
      ).toHaveAttribute('aria-checked', 'false');

      const lockedSwitch = tenantPage
        .getByRole('switch', { name: /Password reset, Email, locked/i })
        .filter({ visible: true })
        .first();
      await expect(lockedSwitch).toHaveAttribute('aria-disabled', 'true');
    } finally {
      await tenantContext.close();
    }
  });
});
