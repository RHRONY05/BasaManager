import { test, expect, type Page, type Locator } from '@playwright/test';
import { GOOD_PASSWORD, clearRateLimits, uiLogin, uniqueEmail, withOwnerDb } from '../helpers/e2e-auth';
import { createLeaseWorld } from '../helpers/e2e-lease';

/**
 * @visual: screenshot baselines of the main screens per role at 1440x900 (desktop project) and 390x844
 * (mobile project). Baselines are PNGs rendered by the machine that made them: font hinting and anti-aliasing
 * differ between Windows, macOS and Linux, so Playwright names the files per platform
 * (`...-desktop-linux.png` are the committed ones, made in the Playwright Docker image; a Windows run would look for
 * `...-desktop-win32.png`) and a run on a platform without baselines has nothing to compare with. For that reason the spec is excluded
 * from the default `pnpm test:e2e` run (like `@capture`) and runs with `pnpm test:visual`.
 * Update after an intended visual change: `pnpm test:visual -- --update-snapshots`.
 *
 * Dynamic content is neutralised, not ignored: the browser clock is fixed, animations are off, and the places
 * that still differ per run (times, e-mail addresses, ids, reference numbers) are masked.
 * The admin console is not baselined: it lists every organisation on the platform, so its content depends on what
 * other specs created in the same database. It is covered by a11y.spec.ts and layout.spec.ts instead.
 */

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';
const FIXED_NOW = new Date('2026-12-07T10:00:00+06:00');

let world: Awaited<ReturnType<typeof createLeaseWorld>>;
let caretakerEmail = '';
let ids = { buildingId: '', leaseId: '', billId: '', requestId: '' };

function masks(page: Page): Locator[] {
  return [
    page.locator('time'),
    page.getByText(/@e2e\.test/),
    page.getByText(/[0-9a-f]{8}-[0-9a-f]{4}-/),
    page.getByText(/RCPT|A11Y|VIS-REF|BM-\d/),
    page.locator('[data-visual-mask]'),
  ];
}

async function shoot(page: Page, name: string, path: string): Promise<void> {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(path);
  await page.locator('h1').first().waitFor({ state: 'visible' });
  await expect(page.locator('[data-skeleton]')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(`${name}.png`, {
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
    mask: masks(page),
    maxDiffPixelRatio: 0.01,
  });
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await clearRateLimits();
  world = await createLeaseWorld({
    buildingName: 'Visual Tower',
    tenantName: 'Visual Tenant',
    depositPoisha: 2000000,
    unpaidBills: [['2026-11-01', 1200000]],
    confirmedPaymentRef: 'VIS-REF-1',
  });
  caretakerEmail = uniqueEmail('visual-caretaker');
  ids = await withOwnerDb(async (db) => {
    const { rows: u } = await db.query(
      `insert into users (email, password_hash, full_name, email_verified_at)
       values ($1, $2, 'Visual Caretaker', now()) returning id`,
      [caretakerEmail, HASHED_PW],
    );
    const { rows: m } = await db.query(
      `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
      [world.orgId, u[0]!['id']],
    );
    await db.query(
      `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
      [world.orgId, m[0]!['id'], world.buildingId],
    );
    const { rows: bill } = await db.query(`select id from bills where lease_id = $1 limit 1`, [
      world.leaseId,
    ]);
    const { rows: req } = await db.query(
      `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, title, description)
       values ($1, $2, $3, $4, $5, 'plumbing', 'Kitchen tap drips', 'The tap drips all night') returning id`,
      [world.orgId, world.buildingId, world.unitId, world.leaseId, world.tenantUserId],
    );
    await db.query(
      `insert into notices (org_id, building_id, title, body, created_by) values ($1, $2, 'Water tank cleaning', 'Water is off on Friday 10 to 12.', $3)`,
      [world.orgId, world.buildingId, world.landlordUserId],
    );
    return {
      buildingId: world.buildingId,
      leaseId: world.leaseId,
      billId: String(bill[0]!['id']),
      requestId: String(req[0]!['id']),
    };
  });
});

test.beforeEach(async ({ page }) => {
  await clearRateLimits();
  await page.clock.setFixedTime(FIXED_NOW);
});

test.describe('Visual baselines @visual', () => {
  test('public and auth screens @visual', async ({ page }) => {
    test.setTimeout(90_000);
    for (const [name, path] of [
      ['landing', '/'],
      ['login', '/login'],
      ['signup', '/signup'],
      ['not-found', '/does-not-exist'],
    ] as const) {
      await shoot(page, name, path);
    }
  });

  test('landlord screens @visual', async ({ page }) => {
    test.setTimeout(150_000);
    await uiLogin(page, world.landlord.email, world.landlord.password, /\/l$/);
    for (const [name, path] of [
      ['landlord-dashboard', '/l'],
      ['landlord-buildings', '/l/buildings'],
      ['landlord-building', `/l/buildings/${ids.buildingId}`],
      ['landlord-lease', `/l/leases/${ids.leaseId}`],
      ['landlord-billing', '/l/billing'],
      ['landlord-bill', `/l/bills/${ids.billId}`],
      ['landlord-payments', '/l/payments'],
      ['landlord-maintenance', '/l/maintenance'],
      ['landlord-notices', '/l/notices'],
      ['landlord-reports', '/l/reports'],
    ] as const) {
      await shoot(page, name, path);
    }
  });

  test('caretaker screens @visual', async ({ page }) => {
    test.setTimeout(90_000);
    await uiLogin(page, caretakerEmail, GOOD_PASSWORD, /\/c$/);
    for (const [name, path] of [
      ['caretaker-today', '/c'],
      ['caretaker-maintenance', '/c/maintenance'],
    ] as const) {
      await shoot(page, name, path);
    }
  });

  test('tenant screens @visual', async ({ page }) => {
    test.setTimeout(120_000);
    await uiLogin(page, world.tenantEmail, GOOD_PASSWORD, /\/t$/);
    for (const [name, path] of [
      ['tenant-home', '/t'],
      ['tenant-bills', '/t/bills'],
      ['tenant-bill', `/t/bills/${ids.billId}`],
      ['tenant-requests', '/t/requests'],
      ['tenant-lease', '/t/lease'],
    ] as const) {
      await shoot(page, name, path);
    }
  });
});
