import { test, expect } from '@playwright/test';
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

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

test.beforeEach(async () => {
  await clearRateLimits();
});

test.describe('Maintenance end-to-end flow & realtime updates (V12)', () => {
  test('tenant creates with photo -> staff assigns/progresses -> tenant sees live updates without reload -> invalid 409 not shown -> resolves -> tenant closes', async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const landlord = await createVerifiedLandlord();
    const caretakerEmail = uniqueEmail('caretaker-v12');
    const tenantEmail = uniqueEmail('tenant-v12');

    let orgId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      if (!orgRow) throw new Error('Landlord org not found');
      orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [buildingRow],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Shanti Neer', 'House 14, Road 3', 'Nasirabad', 'Chattogram', 900, 1, 10, 2) returning id`,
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

      // Caretaker
      const {
        rows: [ctUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Jamal Uddin', now()) returning id`,
        [caretakerEmail, HASHED_PW],
      );
      const {
        rows: [ctMembership],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ctUser['id']],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMembership['id'], buildingId],
      );

      // Tenant + active lease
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
        rows: [leaseRow],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-10-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, unitId, landlordUserId],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, leaseRow['id'], tenantMembership['id']],
      );
    });

    // 1. Tenant signs in in a separate context, navigates to /t/requests/new, uploads a photo, creates request
    const tenantContext = await browser.newContext();
    const tenantPage = await tenantContext.newPage();
    try {
      const wsReady = tenantPage.waitForEvent('websocket', {
        predicate: (ws) => ws.url().includes('/socket.io'),
        timeout: 10_000,
      });

      await uiLogin(tenantPage, tenantEmail, GOOD_PASSWORD, /\/t$/);
      await wsReady;
      await tenantPage.waitForTimeout(200);

      await tenantPage.goto('/t/requests');
      await expect(
        tenantPage.getByRole('heading', { name: 'Maintenance Requests', exact: true }),
      ).toBeVisible();
      await tenantPage.locator('.page-head').getByRole('link', { name: 'New request' }).click();
      await expect(tenantPage).toHaveURL(/\/t\/requests\/new$/);

      await tenantPage.getByRole('radio', { name: 'Plumbing' }).click();
      await tenantPage.getByLabel('Short title').fill('Kitchen sink leaking under cabinet');
      await tenantPage
        .getByLabel("What's happening?")
        .fill('Water drips from the pipe joint whenever the tap is open.');

      await tenantPage.getByTestId('maintenance-photo-input').setInputFiles({
        name: 'sink-leak.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      await expect(tenantPage.getByAltText('Maintenance photo 1')).toBeVisible({ timeout: 8000 });

      await tenantPage
        .getByRole('button', { name: 'Send request' })
        .filter({ visible: true })
        .first()
        .click();

      await expect(tenantPage).toHaveURL(/\/t\/requests\/[0-9a-f-]+$/);
      const requestId = tenantPage.url().split('/').pop()!;

      await expect(
        tenantPage.getByRole('heading', { name: 'Kitchen sink leaking under cabinet' }),
      ).toBeVisible();
      await expect(tenantPage.getByTestId('request-status-badge')).toHaveText('Open');
      await expect(tenantPage.getByAltText('Maintenance photo 1')).toBeVisible({ timeout: 8000 });

      // Allow room:join for request:<id> to register on the server
      await tenantPage.waitForTimeout(300);

      // 2. Landlord assigns the request to Jamal Uddin
      await uiLogin(page, landlord.email, landlord.password, /\/l$/);
      await page.goto('/l/maintenance');
      const cardOrRow = page
        .locator(`[data-testid="request-card-${requestId}"], [data-testid="request-row-${requestId}"]`)
        .filter({ visible: true })
        .first();
      await expect(cardOrRow).toBeVisible({ timeout: 8000 });
      await cardOrRow.click();

      const landlordDrawer = page.getByRole('dialog');
      await expect(landlordDrawer.getByLabel('Assigned to')).toBeVisible();
      await landlordDrawer.getByRole('button', { name: 'Assign', exact: true }).click();
      await expect(landlordDrawer.getByTestId('request-status-badge')).toHaveText('Assigned');

      // Tenant sees live update to Assigned without reload
      await expect(tenantPage.getByTestId('request-status-badge')).toHaveText('Assigned', { timeout: 8000 });

      // 3. Caretaker signs in (in another context), views Today page, opens request, starts work -> resolves
      const caretakerContext = await browser.newContext();
      const caretakerPage = await caretakerContext.newPage();
      try {
        await uiLogin(caretakerPage, caretakerEmail, GOOD_PASSWORD, /\/c$/);
        await expect(caretakerPage.getByRole('heading', { name: 'My assigned requests' })).toBeVisible();
        await expect(caretakerPage.getByText('Kitchen sink leaking under cabinet')).toBeVisible();
        await caretakerPage.getByText('Kitchen sink leaking under cabinet').click();

        await expect(caretakerPage).toHaveURL(new RegExp(`/c/maintenance\\?request=${requestId}$`));
        const caretakerDrawer = caretakerPage.getByRole('dialog');
        await expect(caretakerDrawer.getByTestId('request-status-badge')).toHaveText('Assigned');
        await expect(caretakerDrawer.getByRole('button', { name: 'Start work' })).toBeVisible();
        await caretakerDrawer.getByRole('button', { name: 'Start work' }).click();
        await expect(caretakerDrawer.getByTestId('request-status-badge')).toHaveText('In progress');

        // Tenant sees In progress live without reload
        await expect(tenantPage.getByTestId('request-status-badge')).toHaveText('In progress', {
          timeout: 8000,
        });

        await caretakerDrawer.getByRole('button', { name: 'Mark resolved' }).click();
        await expect(caretakerDrawer.getByTestId('request-status-badge')).toHaveText('Resolved');

        // Tenant sees Resolved banner + status + Close / Reopen buttons live without reload
        await expect(tenantPage.getByTestId('request-status-badge')).toHaveText('Resolved', {
          timeout: 8000,
        });
        await expect(tenantPage.getByTestId('resolved-action-banner')).toBeVisible({ timeout: 8000 });
        await expect(tenantPage.getByRole('button', { name: 'Yes, close request' })).toBeVisible();
        await expect(tenantPage.getByRole('button', { name: 'Still a problem, reopen' })).toBeVisible();

        // Disallowed transition button is not rendered, and calling it via API returns 409
        await expect(caretakerDrawer.getByRole('button', { name: 'Start work' })).toHaveCount(0);
        const ctCookies = await caretakerContext.cookies();
        const ctCsrf = ctCookies.find((c) => c.name === 'bm_csrf')?.value ?? '';
        const invalidRes = await caretakerPage.request.post(`/api/maintenance/${requestId}/status`, {
          data: { to: 'in_progress' },
          headers: {
            'X-CSRF-Token': ctCsrf,
            'X-Org-Id': orgId,
            Origin: new URL(caretakerPage.url()).origin,
          },
        });
        expect(invalidRes.status()).toBe(409);
      } finally {
        await caretakerContext.close();
      }

      // 4. Tenant closes the request
      await tenantPage.getByRole('button', { name: 'Yes, close request' }).click();
      await expect(tenantPage.getByTestId('request-status-badge')).toHaveText('Closed', { timeout: 8000 });
      await expect(tenantPage.getByTestId('resolved-action-banner')).toHaveCount(0);
    } finally {
      await tenantContext.close();
    }
  });
});
