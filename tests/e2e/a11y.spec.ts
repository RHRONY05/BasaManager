import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createPlatformAdmin,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';
import { createLeaseWorld } from '../helpers/e2e-lease';

/**
 * Accessibility (V16): axe-core on every main page of every role, light and dark, at the project's viewport
 * (1440 desktop, 390 mobile). Zero violations of impact serious or critical. No rule and no element is
 * excluded: a violation is fixed in the app. Moderate and minor findings are listed in the test output only.
 */

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

const SCHEMES = ['light', 'dark'] as const;

interface Ids {
  buildingId: string;
  leaseId: string;
  tenantMembershipId: string;
  billId: string;
  requestId: string;
}

async function scan(page: Page, path: string, scheme: string): Promise<string[]> {
  await page.goto(path);
  const heading = await page
    .locator('h1:visible, h2:visible, [role="dialog"]:visible')
    .first()
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!heading)
    return [`${path} [${scheme}] page-has-heading-one: no visible heading (or dialog) within 15 s`];
  await expect(page.locator('[data-skeleton]')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  const { violations } = await new AxeBuilder({ page }).analyze();
  const blocking = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const minor = violations.filter((v) => !blocking.includes(v));
  if (minor.length > 0) {
    console.log(
      `axe (non-blocking) ${path} ${scheme}: ${minor.map((v) => `${v.id}(${v.impact})`).join(', ')}`,
    );
  }
  return blocking.map(
    (v) =>
      `${path} [${scheme}] ${v.id} (${v.impact}): ${v.help}\n` +
      v.nodes
        .slice(0, 4)
        .map((n) => `    ${n.target.join(' ')}\n      ${n.failureSummary?.replace(/\n/g, '\n      ')}`)
        .join('\n'),
  );
}

async function scanAll(page: Page, paths: string[], scheme: (typeof SCHEMES)[number]): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  const found: string[] = [];
  for (const p of paths) found.push(...(await scan(page, p, scheme)));
  expect(found, found.join('\n')).toEqual([]);
}

let ids: Ids;
let world: Awaited<ReturnType<typeof createLeaseWorld>>;
let caretakerEmail = '';
let admin: { email: string; password: string };

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await clearRateLimits();
  world = await createLeaseWorld({
    buildingName: 'Accessibility Tower',
    depositPoisha: 2000000,
    unpaidBills: [['2026-11-01', 1200000]],
    confirmedPaymentRef: 'A11Y-REF-1',
  });
  admin = await createPlatformAdmin();
  caretakerEmail = uniqueEmail('a11y-caretaker');
  ids = await withOwnerDb(async (db) => {
    const { rows: u } = await db.query(
      `insert into users (email, password_hash, full_name, email_verified_at)
       values ($1, $2, 'Jamal Caretaker', now()) returning id`,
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
    const { rows: tm } = await db.query(`select id from memberships where org_id = $1 and user_id = $2`, [
      world.orgId,
      world.tenantUserId,
    ]);
    const { rows: bill } = await db.query(`select id from bills where lease_id = $1 limit 1`, [
      world.leaseId,
    ]);
    const { rows: req } = await db.query(
      `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, title, description)
       values ($1, $2, $3, $4, $5, 'plumbing', 'Kitchen tap drips', 'The tap drips all night')
       returning id`,
      [world.orgId, world.buildingId, world.unitId, world.leaseId, world.tenantUserId],
    );
    await db.query(
      `insert into notices (org_id, building_id, title, body, created_by) values ($1, $2, 'Water tank cleaning', 'Water is off on Friday 10 to 12.', $3)`,
      [world.orgId, world.buildingId, world.landlordUserId],
    );
    return {
      buildingId: world.buildingId,
      leaseId: world.leaseId,
      tenantMembershipId: String(tm[0]!['id']),
      billId: String(bill[0]!['id']),
      requestId: String(req[0]!['id']),
    };
  });
});

test.beforeEach(async () => {
  await clearRateLimits();
});

test.describe('Accessibility (axe, serious and critical)', () => {
  for (const scheme of SCHEMES) {
    test(`public and auth pages, ${scheme}`, async ({ page }) => {
      test.setTimeout(120_000);
      await scanAll(
        page,
        [
          '/',
          '/login',
          '/signup',
          '/forgot-password',
          '/reset-password',
          '/verify-email',
          `/invite/${randomUUID().replace(/-/g, '')}`,
          '/does-not-exist',
        ],
        scheme,
      );
    });

    test(`landlord pages, ${scheme}`, async ({ page }) => {
      test.setTimeout(180_000);
      await uiLogin(page, world.landlord.email, world.landlord.password, /\/l$/);
      await scanAll(
        page,
        [
          '/l',
          '/l/buildings',
          `/l/buildings/${ids.buildingId}`,
          '/l/tenants',
          '/l/leases/new',
          `/l/leases/${ids.leaseId}`,
          `/l/tenants/${ids.tenantMembershipId}`,
          '/l/team',
          '/l/settings',
          '/l/billing',
          `/l/bills/${ids.billId}`,
          '/l/payments',
          '/l/maintenance',
          `/l/maintenance?request=${ids.requestId}`,
          '/l/notices',
          '/l/reports',
          '/account',
          '/notifications',
        ],
        scheme,
      );
    });

    test(`caretaker pages, ${scheme}`, async ({ page }) => {
      test.setTimeout(120_000);
      await uiLogin(page, caretakerEmail, GOOD_PASSWORD, /\/c$/);
      await scanAll(
        page,
        [
          '/c',
          '/c/billing',
          '/c/payments',
          '/c/maintenance',
          `/c/maintenance?request=${ids.requestId}`,
          '/c/notices',
          '/account',
          '/notifications',
        ],
        scheme,
      );
    });

    test(`tenant pages, ${scheme}`, async ({ page }) => {
      test.setTimeout(150_000);
      await uiLogin(page, world.tenantEmail, GOOD_PASSWORD, /\/t$/);
      await scanAll(
        page,
        [
          '/t',
          '/t/bills',
          `/t/bills/${ids.billId}`,
          '/t/requests',
          '/t/requests/new',
          `/t/requests/${ids.requestId}`,
          '/t/notices',
          '/t/lease',
          '/t/account',
          '/pay/result?result=success',
          '/notifications',
        ],
        scheme,
      );
    });

    test(`admin pages, ${scheme}`, async ({ page }) => {
      test.setTimeout(90_000);
      await uiLogin(page, admin.email, admin.password, /\/a$/);
      await scanAll(page, ['/a', '/a/health'], scheme);
    });
  }
});
