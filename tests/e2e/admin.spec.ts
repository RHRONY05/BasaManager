import { test, expect } from '@playwright/test';
import {
  clearRateLimits,
  createPlatformAdmin,
  createVerifiedLandlord,
  GOOD_PASSWORD,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

test.describe('Platform Admin (V14)', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('platform admin signs in to /a, never sees bill/payment amounts, suspends and reactivates org, and views /a/health', async ({
    page,
  }) => {
    const uniqueOrgName = `Admin Target ${Date.now()}`;
    const landlord = await createVerifiedLandlord({ orgName: uniqueOrgName });
    const tenantEmail = uniqueEmail('tenant-admin-test');
    const admin = await createPlatformAdmin();

    let orgId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      if (!orgRow) throw new Error('Org not found');
      orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [tUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Tenant Hidden Amount', now()) returning id`,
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
         values ($1, 'Secret Money Tower', 'Road 9', 'Gulshan', 'Dhaka', 900, 1, 10, 5) returning id`,
        [orgId],
      );
      const {
        rows: [unit],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '5A', 5, 'family_flat', 4500000, 'none') returning id`,
        [orgId, bld['id']],
      );
      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 4500000, 0, 'active', $3) returning id`,
        [orgId, unit['id'], landlordUserId],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, lease['id'], tMem['id']],
      );
      // Bill ৳45,000 & Payment ৳45,000 that admin must NEVER see
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, '2026-11-01', '2026-11-10', 'paid', 4500000, 4500000, now(), $3)`,
        [orgId, lease['id'], landlordUserId],
      );
    });

    // 1. Admin logs in via UI and lands on /a
    await uiLogin(page, admin.email, admin.password, /\/a$/);
    await expect(page.getByRole('heading', { name: 'Organisations' })).toBeVisible();

    // Search for the created org
    await page.getByTestId('admin-org-search').fill(uniqueOrgName);
    // Table row (desktop) and card (mobile) both render the name; slug is lowercase.
    await expect(page.getByText(uniqueOrgName, { exact: true }).filter({ visible: true })).toHaveCount(1);

    // Admin must NEVER see bill or payment amounts
    const adminBodyText = await page.locator('main').innerText();
    expect(adminBodyText).not.toContain('৳');
    expect(adminBodyText).not.toContain('45,000');

    // 2. Suspend the organisation with required reason
    await page
      .locator(`[data-org-id="${orgId}"] [data-action="suspend"]`)
      .filter({ visible: true })
      .first()
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByLabel(/^reason/i).fill('Compliance audit hold');
    await page.getByTestId('confirm-org-action').click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(
      page.locator(`[data-org-id="${orgId}"] [data-action="reactivate"]`).filter({ visible: true }).first(),
    ).toBeVisible();

    // 3. Visit /a/health
    await page
      .getByRole('link', { name: /System health/i })
      .filter({ visible: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/a\/health$/);
    await expect(page.getByRole('heading', { name: 'System Health' })).toBeVisible();
    await expect(page.getByTestId('health-counts')).toBeVisible();
    const healthBodyText = await page.locator('main').innerText();
    expect(healthBodyText).not.toContain('৳');
    expect(healthBodyText).not.toContain('45,000');

    // 4. Reactivate the organisation from /a
    await page
      .getByRole('link', { name: /All organisations/i })
      .filter({ visible: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/a$/);
    await page.getByTestId('admin-org-search').fill(uniqueOrgName);
    await page
      .locator(`[data-org-id="${orgId}"] [data-action="reactivate"]`)
      .filter({ visible: true })
      .first()
      .click();
    await page.getByTestId('confirm-org-action').click();
    await expect(
      page.locator(`[data-org-id="${orgId}"] [data-action="suspend"]`).filter({ visible: true }).first(),
    ).toBeVisible();

    // 5. Verify landlord regains access after reactivation
    await page.getByTestId('account-menu-button').filter({ visible: true }).first().click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await uiLogin(page, landlord.email, GOOD_PASSWORD, /\/l$/);
    await expect(page.getByTestId('kpi-occupancy')).toBeVisible();
  });
});
