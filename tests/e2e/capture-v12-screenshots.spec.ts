import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

test.describe('V12 Visual Evidence Capture @capture', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('captures screenshots for V12 maintenance board/list, drawer, new request, and request detail', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const HASHED_PW =
      '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

    const landlord = await createVerifiedLandlord();
    const ctEmail = uniqueEmail('ct-v12-shot');
    const tenantEmail = uniqueEmail('t-v12-shot');
    let drawerRequestId = '';
    let resolvedRequestId = '';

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
        rows: [bldRow],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city)
         values ($1, 'Shanti Neer', 'House 14, Road 3', 'Nasirabad', 'Chattogram') returning id`,
        [orgId],
      );
      const bldId = String(bldRow['id']);

      const {
        rows: [unitRow],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1800000, 'none') returning id`,
        [orgId, bldId],
      );
      const unitId = String(unitRow['id']);

      const {
        rows: [ctUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Jamal Uddin', now()) returning id`,
        [ctEmail, HASHED_PW],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ctUser['id']],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], bldId],
      );

      const {
        rows: [tUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Nusrat Jahan', now()) returning id`,
        [tenantEmail, HASHED_PW],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tUser['id']],
      );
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
        [orgId, leaseId, tMem['id']],
      );

      // Seed requests across columns
      const {
        rows: [rOpen],
      } = await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status)
         values ($1, $2, $3, $4, $5, 'lift', 'urgent', 'Lift stops between 3rd and 4th floor', 'Door opens halfway.', 'open') returning id`,
        [orgId, bldId, unitId, leaseId, tUser['id']],
      );

      const {
        rows: [rAssigned],
      } = await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to)
         values ($1, $2, $3, $4, $5, 'plumbing', 'normal', 'Kitchen sink leaking under the cabinet', 'Water drips from the pipe joint whenever the tap is on.', 'assigned', $6) returning id`,
        [orgId, bldId, unitId, leaseId, tUser['id'], ctMem['id']],
      );
      drawerRequestId = String(rAssigned['id']);

      const {
        rows: [rInProgress],
      } = await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to)
         values ($1, $2, $3, $4, $5, 'gas', 'urgent', 'Gas burner flame very low', 'Pressure dropped this morning.', 'in_progress', $6) returning id`,
        [orgId, bldId, unitId, leaseId, tUser['id'], ctMem['id']],
      );

      const {
        rows: [rResolved],
      } = await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to, resolved_at)
         values ($1, $2, $3, $4, $5, 'cleaning', 'normal', 'Water tank cleaning', 'Completed annual cleaning.', 'resolved', $6, now()) returning id`,
        [orgId, bldId, unitId, leaseId, tUser['id'], ctMem['id']],
      );
      resolvedRequestId = String(rResolved['id']);

      await db.query(
        `insert into maintenance_events (org_id, request_id, actor_id, kind, to_status, body)
         values
           ($1, $2, $3, 'created', 'open', null),
           ($1, $4, $3, 'created', 'open', null),
           ($1, $4, $5, 'assigned', 'assigned', 'Assigned to Jamal Uddin'),
           ($1, $4, $6, 'comment', null, 'Plumber Shafiq will come tomorrow at 11 AM.'),
           ($1, $7, $3, 'created', 'open', null),
           ($1, $8, $3, 'created', 'open', null),
           ($1, $8, $6, 'status', 'resolved', 'Tank cleaned and flushed.')`,
        [
          orgId,
          rOpen['id'],
          tUser['id'],
          drawerRequestId,
          landlordUserId,
          ctUser['id'],
          rInProgress['id'],
          resolvedRequestId,
        ],
      );
    });

    const outDir = path.resolve(process.cwd(), 'docs/public/screenshots/maintenance');
    fs.mkdirSync(outDir, { recursive: true });

    const snap = async (p: Page, name: string, width: number, height: number, scheme: 'light' | 'dark') => {
      await p.setViewportSize({ width, height });
      await p.emulateMedia({ colorScheme: scheme });
      await p.waitForTimeout(250);
      await p.screenshot({ path: path.join(outDir, `${name}-${width}-${scheme}.png`), fullPage: false });
    };

    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await page.goto('/l/maintenance');
    await expect(page.getByRole('heading', { name: 'Maintenance' })).toBeVisible();
    await snap(page, 'board', 1440, 900, 'light');
    await snap(page, 'board', 390, 844, 'light');
    await snap(page, 'board', 390, 844, 'dark');
    await snap(page, 'board', 360, 844, 'dark');

    await page.goto(`/l/maintenance?requestId=${drawerRequestId}`);
    await expect(page.locator('#drawer-request-title')).toBeVisible();
    await snap(page, 'drawer', 1440, 900, 'light');
    await snap(page, 'drawer', 390, 844, 'light');
    await snap(page, 'drawer', 390, 844, 'dark');
    await snap(page, 'drawer', 360, 844, 'dark');

    // Switch to tenant for request-new and request-detail
    await page.context().clearCookies();
    await uiLogin(page, tenantEmail, GOOD_PASSWORD, /\/t$/);

    await page.goto('/t/requests/new');
    await expect(page.getByRole('heading', { name: 'New request' })).toBeVisible();
    await snap(page, 'request-new', 1440, 900, 'light');
    await snap(page, 'request-new', 390, 844, 'light');
    await snap(page, 'request-new', 390, 844, 'dark');
    await snap(page, 'request-new', 360, 844, 'dark');

    await page.goto(`/t/requests/${resolvedRequestId}`);
    await expect(page.getByTestId('resolved-action-banner')).toBeVisible();
    await snap(page, 'request-detail', 1440, 900, 'light');
    await snap(page, 'request-detail', 390, 844, 'light');
    await snap(page, 'request-detail', 390, 844, 'dark');
    await snap(page, 'request-detail', 360, 844, 'dark');
  });
});
