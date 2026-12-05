import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createPlatformAdmin,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

function dhakaMonth(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit' })
    .format(new Date())
    .slice(0, 7);
}

test.describe('V14 Visual Evidence Capture @capture', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('captures dashboards, reports, admin and the suspended screen at 1440 and 390', async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);

    const landlord = await createVerifiedLandlord({
      fullName: 'Farhana Chowdhury',
      orgName: 'Chowdhury Properties',
    });
    const suspendedLandlord = await createVerifiedLandlord({
      fullName: 'Kamal Hossain',
      orgName: 'Hossain Holdings',
    });
    const admin = await createPlatformAdmin();
    const caretakerEmail = uniqueEmail('caretaker-v14-shot');
    const tenantEmail = uniqueEmail('tenant-v14-shot');
    const thisMonth = dhakaMonth();

    await withOwnerDb(async (db) => {
      const {
        rows: [m],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      const orgId = String(m['org_id']);
      const landlordUserId = String(m['user_id']);

      const {
        rows: [ct],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Karim Caretaker', now()) returning id`,
        [caretakerEmail, HASHED_PW],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ct['id']],
      );
      const {
        rows: [tu],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Nusrat Jahan', now()) returning id`,
        [tenantEmail, HASHED_PW],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tu['id']],
      );
      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Shanti Neer', 'House 12, Road 3', 'Nasirabad', 'Chattogram', 900, 1, 10, 2) returning id`,
        [orgId],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], bld['id']],
      );
      const {
        rows: [u4a],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1800000, 'submeter') returning id`,
        [orgId, bld['id']],
      );
      await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4B', 4, 'family_flat', 1500000, 'none')`,
        [orgId, bld['id']],
      );
      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, u4a['id'], landlordUserId],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, lease['id'], tMem['id']],
      );
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, $3, '2026-01-10', 'partially_paid', 1800000, 600000, now(), $4)`,
        [orgId, lease['id'], `${thisMonth}-01`, landlordUserId],
      );
      await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to)
         values ($1, $2, $3, $4, $5, 'gas', 'urgent', 'Kitchen gas smell', 'Urgent repair needed', 'assigned', $6)`,
        [orgId, bld['id'], u4a['id'], lease['id'], tu['id'], ctMem['id']],
      );
      await db.query(
        `insert into notices (org_id, building_id, title, body, pinned, created_by)
         values ($1, $2, 'Water supply off on Sunday', 'WASA repairs the main line, 10 AM to 2 PM.', true, $3)`,
        [orgId, bld['id'], landlordUserId],
      );

      // A second organisation that the admin has suspended (its landlord sees the suspended screen).
      await db.query(
        `update organizations set status = 'suspended' where id = (
           select m.org_id from users u join memberships m on m.user_id = u.id where u.email = $1)`,
        [suspendedLandlord.email],
      );
    });

    const outDir = path.resolve(process.cwd(), 'docs/public/screenshots/dashboards');
    fs.mkdirSync(outDir, { recursive: true });

    const snap = async (p: Page, name: string) => {
      for (const v of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await p.setViewportSize(v);
        await p.emulateMedia({ colorScheme: 'light' });
        await p.waitForTimeout(300);
        await p.screenshot({ path: path.join(outDir, `${name}-${v.width}.png`), fullPage: false });
      }
    };

    // Landlord dashboard and reports
    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await expect(page.getByTestId('kpi-billed')).toBeVisible();
    await snap(page, 'landlord-dashboard');
    await page.goto('/l/reports');
    await expect(page.getByTestId('generate-building-statement')).toBeEnabled();
    await snap(page, 'landlord-reports');

    const other = async (email: string, password: string, home: RegExp, name: string, ready: string) => {
      const ctx = await browser.newContext();
      const p = await ctx.newPage();
      try {
        await uiLogin(p, email, password, home);
        await expect(p.getByTestId(ready)).toBeVisible();
        await snap(p, name);
      } finally {
        await ctx.close();
      }
    };
    await other(caretakerEmail, GOOD_PASSWORD, /\/c$/, 'caretaker-today', 'claims-count');
    await other(tenantEmail, GOOD_PASSWORD, /\/t$/, 'tenant-home', 'tenant-due-total');

    // Platform admin: organisations and health
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    try {
      await uiLogin(adminPage, admin.email, admin.password, /\/a$/);
      await expect(adminPage.getByRole('heading', { name: 'Organisations' })).toBeVisible();
      await expect(adminPage.getByTestId('admin-org-search')).toBeVisible();
      await snap(adminPage, 'admin-orgs');
      await adminPage.goto('/a/health');
      await expect(adminPage.getByRole('heading', { name: /System health/i }).first()).toBeVisible();
      await snap(adminPage, 'admin-health');
    } finally {
      await adminCtx.close();
    }

    // Suspended organisation screen
    const susCtx = await browser.newContext();
    const susPage = await susCtx.newPage();
    try {
      await uiLogin(susPage, suspendedLandlord.email, suspendedLandlord.password, /\/l$/);
      await expect(susPage.getByRole('heading', { name: /suspended/i }).first()).toBeVisible();
      await snap(susPage, 'suspended');
    } finally {
      await susCtx.close();
    }
  });
});
