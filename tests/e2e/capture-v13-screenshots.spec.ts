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

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

const VALID_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('V13 Visual Evidence Capture @capture', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('captures screenshots for V13 notices and documents at 1440 light, 390 light, 390 dark, 360 dark', async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);

    const landlord = await createVerifiedLandlord({
      fullName: 'Farhana Chowdhury',
      orgName: 'Chowdhury Properties',
    });
    const tenantEmail = uniqueEmail('tenant-v13-shot');

    let orgId = '';
    let landlordUserId = '';
    let buildingId = '';
    let leaseId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      orgId = String(orgRow['org_id']);
      landlordUserId = String(orgRow['user_id']);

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
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Shanti Neer', 'House 12, Road 3', 'Nasirabad', 'Chattogram', 900, 1, 10, 2) returning id`,
        [orgId],
      );
      buildingId = String(bld['id']);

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
      leaseId = String(lease['id']);

      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, leaseId, tMem['id']],
      );

      await db.query(
        `insert into notices (org_id, building_id, title, body, pinned, created_by)
         values
           ($1, $2, 'Water supply off on Sunday, 10 AM – 2 PM', 'WASA is repairing the main line on Road 3. Please store water on Saturday night.', true, $3),
           ($1, $2, 'Lift service every first Friday', 'The lift is stopped from 9 AM to 11 AM on the first Friday of each month.', false, $3)`,
        [orgId, buildingId, landlordUserId],
      );
    });

    const noticesOutDir = path.resolve(process.cwd(), 'docs/public/screenshots/notices');
    const docsOutDir = path.resolve(process.cwd(), 'docs/public/screenshots/documents');
    fs.mkdirSync(noticesOutDir, { recursive: true });
    fs.mkdirSync(docsOutDir, { recursive: true });

    const snapSet = async (p: Page, outDir: string, name: string) => {
      const variants: Array<{ width: number; height: number; scheme: 'light' | 'dark' }> = [
        { width: 1440, height: 900, scheme: 'light' },
        { width: 390, height: 844, scheme: 'light' },
        { width: 390, height: 844, scheme: 'dark' },
        { width: 360, height: 844, scheme: 'dark' },
      ];
      for (const v of variants) {
        await p.setViewportSize({ width: v.width, height: v.height });
        await p.emulateMedia({ colorScheme: v.scheme });
        await p.waitForTimeout(250);
        await p.screenshot({
          path: path.join(outDir, `${name}-${v.width}-${v.scheme}.png`),
          fullPage: false,
        });
      }
    };

    // Landlord notices + lease documents
    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await page.goto('/l/notices');
    await expect(page.getByText('Water supply off on Sunday, 10 AM – 2 PM')).toBeVisible();
    await snapSet(page, noticesOutDir, 'landlord-notices');

    await page.goto(`/l/leases/${leaseId}`);
    await page.getByRole('tab', { name: /Documents/i }).click();
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    const uploadDialog = page.getByRole('dialog');
    await uploadDialog.getByLabel('Document type', { exact: true }).selectOption('nid_front');
    await uploadDialog.getByLabel('File', { exact: true }).setInputFiles({
      name: 'nid-front.png',
      mimeType: 'image/png',
      buffer: VALID_PNG_BUFFER,
    });
    await uploadDialog.getByRole('button', { name: 'Upload document', exact: true }).click();
    await expect(page.getByText('NID — front', { exact: true })).toBeVisible();
    await snapSet(page, docsOutDir, 'lease-documents');

    // Tenant home + notices + lease documents
    const tenantContext = await browser.newContext();
    const tenantPage = await tenantContext.newPage();
    try {
      await uiLogin(tenantPage, tenantEmail, GOOD_PASSWORD, /\/t$/);
      await expect(tenantPage.getByTestId('tenant-home-notice')).toBeVisible();
      await snapSet(tenantPage, noticesOutDir, 'tenant-home-notice');

      await tenantPage.goto('/t/notices');
      await expect(tenantPage.getByText('Water supply off on Sunday, 10 AM – 2 PM')).toBeVisible();
      await snapSet(tenantPage, noticesOutDir, 'tenant-notices');

      await tenantPage.goto('/t/lease');
      await expect(tenantPage.getByText('NID — front', { exact: true })).toBeVisible();
      await snapSet(tenantPage, docsOutDir, 'tenant-lease-documents');
    } finally {
      await tenantContext.close();
    }
  });
});
