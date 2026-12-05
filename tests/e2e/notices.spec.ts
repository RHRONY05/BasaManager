import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

test.beforeEach(async () => {
  await clearRateLimits();
});

test.describe('Building Notices (V13)', () => {
  test('notice posted -> tenant bell and home update live -> caretaker edits without delete -> landlord deletes', async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(90_000);

    const landlord = await createVerifiedLandlord();
    const caretakerEmail = uniqueEmail('caretaker-v13');
    const tenantEmail = uniqueEmail('tenant-v13');

    let orgId = '';
    let landlordUserId = '';
    let buildingId = '';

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
        rows: [ctUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Jamal Caretaker', now()) returning id`,
        [caretakerEmail, HASHED_PW],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ctUser['id']],
      );

      const {
        rows: [tUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Nusrat Tenant', now()) returning id`,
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
         values ($1, 'Shanti Neer', 'House 12, Road 3', 'Nasirabad', 'Chattogram', 900, 1, 10, 2) returning id`,
        [orgId],
      );
      buildingId = String(bld['id']);

      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], buildingId],
      );

      const {
        rows: [unit],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1800000, 'none') returning id`,
        [orgId, buildingId],
      );

      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-10-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, unit['id'], landlordUserId],
      );

      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, lease['id'], tMem['id']],
      );
    });

    // 1. Open tenant browser context and stay on /t watching bell + home
    const tenantContext = await browser.newContext();
    const tenantPage = await tenantContext.newPage();
    try {
      const wsReady = tenantPage.waitForEvent('websocket', {
        predicate: (ws) => ws.url().includes('/socket.io'),
        timeout: 10_000,
      });
      await uiLogin(tenantPage, tenantEmail, GOOD_PASSWORD, /\/t$/);
      await expect(tenantPage.getByTestId('notification-bell-count')).toHaveCount(0);
      await expect(tenantPage.getByTestId('tenant-home-notice')).toHaveCount(0);

      await wsReady;
      await tenantPage.waitForTimeout(300);

      // 2. Landlord posts a pinned notice from /l/notices
      await uiLogin(page, landlord.email, landlord.password, /\/l$/);
      await page.goto('/l/notices');
      await expect(page.getByRole('heading', { name: 'Notices', exact: true })).toBeVisible();

      const isMobile = testInfo.project.name === 'mobile';
      let composerScope = page.locator('form').first();
      if (isMobile) {
        await page.getByTestId('new-notice-mobile-btn').click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        composerScope = dialog;
      }

      await composerScope.getByLabel('Title', { exact: true }).fill('Water tank cleaning on Sunday');
      await composerScope
        .getByLabel('Message', { exact: true })
        .fill('Please store water on Saturday night.');
      await composerScope.getByRole('switch', { name: 'Pin to top', exact: true }).click();
      await composerScope.getByRole('button', { name: 'Post notice', exact: true }).click();

      const noticeCard = page.locator('article.notice').filter({ hasText: 'Water tank cleaning on Sunday' });
      await expect(noticeCard).toBeVisible();
      await expect(noticeCard).toHaveClass(/notice--pinned/);

      // 3. Deliver outbox notifications synchronously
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

      // 4. Tenant's open /t tab receives live bell update AND live pinned notice on Home without reload
      await expect(tenantPage.getByTestId('notification-bell-count')).toHaveText('1', { timeout: 8000 });
      const homeNoticeSection = tenantPage.getByTestId('tenant-home-notice');
      await expect(homeNoticeSection).toBeVisible({ timeout: 8000 });
      await expect(
        homeNoticeSection.getByText('Water tank cleaning on Sunday', { exact: true }),
      ).toBeVisible();

      // Navigate to /t/notices
      await homeNoticeSection.getByRole('link', { name: 'All notices', exact: true }).click();
      await expect(tenantPage).toHaveURL(/\/t\/notices$/);
      await expect(
        tenantPage.locator('article.notice').filter({ hasText: 'Water tank cleaning on Sunday' }),
      ).toBeVisible();
    } finally {
      await tenantContext.close();
    }

    // 5. Caretaker signs in, visits /c/notices, can edit, has NO Delete button
    const caretakerContext = await browser.newContext();
    const caretakerPage = await caretakerContext.newPage();
    try {
      await uiLogin(caretakerPage, caretakerEmail, GOOD_PASSWORD, /\/c$/);
      await caretakerPage.goto('/c/notices');
      const ctNoticeCard = caretakerPage
        .locator('article.notice')
        .filter({ hasText: 'Water tank cleaning on Sunday' });
      await expect(ctNoticeCard).toBeVisible();

      await ctNoticeCard.locator('button[data-testid^="notice-actions-"]').click();
      const menu = caretakerPage.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: 'Edit', exact: true })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0);

      await menu.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      const editDialog = caretakerPage.getByRole('dialog');
      await expect(editDialog).toBeVisible();
      await editDialog.getByLabel('Title', { exact: true }).fill('Water tank cleaning on Monday');
      await editDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(
        caretakerPage.locator('article.notice').filter({ hasText: 'Water tank cleaning on Monday' }),
      ).toBeVisible();
    } finally {
      await caretakerContext.close();
    }

    // 6. Landlord reloads /l/notices and deletes the notice
    await page.reload();
    const updatedCard = page.locator('article.notice').filter({ hasText: 'Water tank cleaning on Monday' });
    await expect(updatedCard).toBeVisible();
    await updatedCard.locator('button[data-testid^="notice-actions-"]').click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();

    const confirmDialog = page.getByRole('dialog');
    await expect(
      confirmDialog.getByRole('heading', { name: /Delete notice "Water tank cleaning on Monday"\?/i }),
    ).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'Delete notice', exact: true }).click();

    await expect(updatedCard).toHaveCount(0);
    await page.reload();
    await expect(
      page.locator('article.notice').filter({ hasText: 'Water tank cleaning on Monday' }),
    ).toHaveCount(0);
  });
});
