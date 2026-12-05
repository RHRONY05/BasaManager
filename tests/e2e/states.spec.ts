import { test, expect, type Page } from '@playwright/test';
import { ROUTE_PATHS } from '../../apps/web/src/lib/router/preload';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createPlatformAdmin,
  createVerifiedLandlord,
  insertInvite,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';
import { createLeaseWorld } from '../helpers/e2e-lease';

/** Signs a fresh user of `role` in (the role pages are behind real auth since V5). A new org per call. */
async function signInAs(page: Page, role: 'landlord' | 'caretaker' | 'tenant'): Promise<void> {
  await clearRateLimits();
  const landlord = await createVerifiedLandlord();
  if (role === 'landlord') {
    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    return;
  }
  const token = await insertInvite(landlord.email, uniqueEmail(role), role);
  await page.goto(`/invite/${token}`);
  await page.getByLabel('Your full name').fill('Karim Mia');
  await page.getByLabel('Password', { exact: true }).fill(GOOD_PASSWORD);
  await page.getByRole('button', { name: 'Accept and join' }).click();
  await expect(page).toHaveURL(role === 'caretaker' ? /\/c$/ : /\/t$/);
}

async function startClsObserver(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __clsScore: number }).__clsScore = 0;
    (window as unknown as { __clsSources: string[] }).__clsSources = [];
    const observer = new PerformanceObserver((entryList) => {
      for (const entry of entryList.getEntries()) {
        const ls = entry as unknown as {
          hadRecentInput: boolean;
          value: number;
          sources?: Array<{ node?: Element | null }>;
        };
        if (!ls.hadRecentInput) {
          (window as unknown as { __clsScore: number }).__clsScore += ls.value;
          const nodes = (ls.sources ?? [])
            .map((s) => (s.node ? `${s.node.tagName}.${s.node.className}` : 'null'))
            .join(', ');
          (window as unknown as { __clsSources: string[] }).__clsSources.push(
            `${ls.value.toFixed(5)}:[${nodes}]`,
          );
        }
      }
    });
    observer.observe({ type: 'layout-shift' });
    (window as unknown as { __clsObserver: PerformanceObserver }).__clsObserver = observer;
  });
}

async function getClsScore(page: Page): Promise<number> {
  return page.evaluate(() => {
    const score = (window as unknown as { __clsScore?: number }).__clsScore ?? 0;
    const observer = (window as unknown as { __clsObserver?: PerformanceObserver }).__clsObserver;
    if (observer) {
      observer.disconnect();
    }
    return score;
  });
}

async function getClsSources(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __clsSources?: string[] }).__clsSources ?? []);
}

test.describe('UI States Specs', () => {
  /**
   * Slow API: from the shell at `start`, every nav link changes the URL and shows skeleton or content within
   * 300 ms, then the page renders with CLS < 0.05.
   */
  async function expectInstantNavigation(page: Page, start: string, links: { href: string; name: string }[]) {
    await page.goto(start);
    await page.locator('h1').waitFor({ state: 'visible' });
    await page.evaluate(() => document.fonts.ready);

    // Delay API responses by 2s
    await page.route('**/api/**', async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });

    for (const item of links) {
      await startClsObserver(page);
      const link = page.locator(`a[href="${item.href}"]`).filter({ visible: true }).first();
      await expect(link).toBeVisible();

      const startTime = Date.now();
      await link.click();

      // Within 300ms URL and active nav changed and main has [data-skeleton] or content
      await expect(page).toHaveURL(new RegExp(item.href), { timeout: 300 });
      expect(Date.now() - startTime).toBeLessThanOrEqual(400);

      const mainContent = page.locator('main [data-skeleton], main .rounded-lg');
      await expect(mainContent.first()).toBeVisible({ timeout: 300 });

      // Wait for content to render and check layout shift
      await expect(page.locator('h1')).toHaveText(new RegExp(item.name, 'i'), { timeout: 3000 });
      const cls = await getClsScore(page);
      const clsSources = await getClsSources(page);
      expect(cls, `CLS on ${item.href}: ${clsSources.join(' | ')}`).toBeLessThan(0.05);
    }
  }

  const LANDLORD_LINKS = [
    { href: '/l/buildings', name: 'Buildings' },
    { href: '/l/billing', name: 'Billing' },
    { href: '/l/payments', name: 'Payments' },
    { href: '/l/maintenance', name: 'Maintenance' },
  ];
  const LANDLORD_EXTRA_LINKS = [
    { href: '/l/notices', name: 'Notices' },
    { href: '/l/reports', name: 'Reports' },
    { href: '/l/team', name: 'Team' },
    { href: '/l/settings', name: 'Organisation Settings' },
  ];
  const LANDLORD_PAGE_LINKS = [
    { href: '/l/tenants', name: 'Tenants & Leases' },
    { href: '/l/leases/new', name: 'Create Lease' },
  ];
  const CARETAKER_LINKS = [
    { href: '/c/billing', name: 'Billing' },
    { href: '/c/payments', name: 'Payments' },
    { href: '/c/maintenance', name: 'Maintenance' },
    { href: '/c/notices', name: 'Notices' },
  ];
  const TENANT_LINKS = [
    { href: '/t/bills', name: 'Bills' },
    { href: '/t/requests', name: 'Requests' },
    { href: '/t/notices', name: 'Notices' },
    { href: '/t/account', name: 'Account' },
  ];
  const TENANT_EXTRA_LINKS = [
    { href: '/t/lease', name: 'Lease' },
    { href: '/t/requests/new', name: 'New request' },
  ];

  test('every routed role page is reached by a nav link checked below', () => {
    const covered = new Set([
      '/l',
      '/c',
      '/t',
      ...[
        ...LANDLORD_LINKS,
        ...LANDLORD_EXTRA_LINKS,
        ...LANDLORD_PAGE_LINKS,
        ...CARETAKER_LINKS,
        ...TENANT_LINKS,
        ...TENANT_EXTRA_LINKS,
      ].map((l) => l.href),
    ]);
    const roleRoutes = ROUTE_PATHS.filter((p) => /^\/(l|c|t)(\/|$)/.test(p) && !p.includes(':'));
    expect(roleRoutes.filter((p) => !covered.has(p))).toEqual([]);
  });

  test('check 1: slow API - landlord navigation updates URL and renders within 300ms, CLS < 0.05', async ({
    page,
  }, testInfo) => {
    await signInAs(page, 'landlord');
    const links =
      testInfo.project.name === 'mobile' ? LANDLORD_LINKS : [...LANDLORD_LINKS, ...LANDLORD_EXTRA_LINKS];
    await expectInstantNavigation(page, '/l', links);
  });

  test('check 1b: slow API - tenant navigation updates URL and renders within 300ms, CLS < 0.05', async ({
    page,
  }) => {
    await signInAs(page, 'tenant');
    await expectInstantNavigation(page, '/t', TENANT_LINKS);
  });

  test('check 1c: slow API - caretaker navigation updates URL and renders within 300ms, CLS < 0.05', async ({
    page,
  }) => {
    await signInAs(page, 'caretaker');
    await expectInstantNavigation(page, '/c', CARETAKER_LINKS);
  });

  test('check 1d: slow API - admin navigation updates URL and renders within 300ms, CLS < 0.05', async ({
    page,
  }) => {
    const admin = await createPlatformAdmin();
    await uiLogin(page, admin.email, admin.password, /\/a$/);
    await expectInstantNavigation(page, '/a', [{ href: '/a/health', name: 'System Health' }]);
  });

  test('check 2: slow chunks - shell stays, skeleton and progress bar visible', async ({ page }) => {
    await signInAs(page, 'landlord');
    // Delay JS chunk downloads BEFORE initial navigation so idle-preloads are in flight
    await page.route('**/assets/*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });

    await page.goto('/l');

    // Wait for the shell to render (nav link to /l/buildings visible)
    const buildingsLink = page.locator('a[href="/l/buildings"]').filter({ visible: true }).first();
    await expect(buildingsLink).toBeVisible();

    // Click immediately while chunks are delayed
    await buildingsLink.click();

    // Assert: shell (nav) still visible
    await expect(buildingsLink).toBeVisible();

    // Top progress bar appears when navigation takes > 150ms
    const progressBar = page.locator('[role="progressbar"]');
    await expect(progressBar).toBeVisible({ timeout: 1000 });

    // Skeleton is visible inside layout
    const skeleton = page.locator('main [data-skeleton]');
    await expect(skeleton.first()).toBeVisible();

    // Eventually completes and renders new page within 6000 ms
    await expect(page.locator('h1')).toHaveText(/Buildings/i, { timeout: 6000 });
  });

  test('check 3: cached back navigation is instant with the API delayed', async ({ page }) => {
    await signInAs(page, 'landlord');
    await page.goto('/l');
    await page.locator('h1').waitFor({ state: 'visible' });

    // Wait for initial buildings query to arrive
    await expect(page.getByRole('heading', { name: /Getting started/i })).toBeVisible();

    // Navigate to Buildings client-side by clicking the in-app nav link
    const buildingsLink = page.locator('a[href="/l/buildings"]').filter({ visible: true }).first();
    await buildingsLink.click();
    await expect(page.locator('h1')).toHaveText(/Buildings/i);

    // Now delay all API requests by 2s
    await page.route('**/api/**', async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });

    // Navigate back to /l using browser back button
    await page.goBack();

    // Cached content is displayed immediately within 300 ms without waiting for API
    await expect(page.getByRole('heading', { name: /Getting started/i })).toBeVisible({ timeout: 300 });
  });

  test('check 4: main query 500 shows error card with Retry; Retry after unblocking shows content', async ({
    page,
  }) => {
    await signInAs(page, 'landlord');
    let shouldFail = true;
    let requestCount = 0;

    await page.route('**/api/buildings', async (route) => {
      requestCount++;
      if (shouldFail) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'INTERNAL',
              message: 'Database connection failed',
              requestId: 'req-err-500',
            },
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [],
          }),
        });
      }
    });

    await page.goto('/l');

    // Error card and Retry button should appear after 2 retries (wait up to 10000 ms)
    const retryBtn = page.getByRole('button', { name: /retry/i });
    await expect(retryBtn).toBeVisible({ timeout: 10000 });

    // Assert that /api/buildings was requested 3 times (1 initial + 2 retries) before error card showed
    expect(requestCount).toBeGreaterThanOrEqual(3);

    // Unblock API
    shouldFail = false;

    // Click Retry
    await retryBtn.click();

    // Content appears on success within 3000 ms
    await expect(page.getByRole('heading', { name: /Getting started/i })).toBeVisible({ timeout: 3000 });
  });

  test('check 1d: slow API - lease detail navigation updates URL and renders within 300ms, CLS < 0.05', async ({
    page,
  }) => {
    await signInAs(page, 'landlord');
    const meRes = await page.request.get('/api/me');
    const meData = await meRes.json();
    const orgId = meData.data?.memberships?.[0]?.orgId;
    const cookies = await page.context().cookies();
    const csrf = cookies.find((c) => c.name === 'bm_csrf')?.value ?? '';
    const origin = new URL(page.url()).origin;

    const bldRes = await page.request.post('/api/buildings', {
      data: { name: 'State Tower', address: 'Banani, Dhaka', area: 'Banani', city: 'Dhaka' },
      headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId, Origin: origin },
    });
    const bldId = (await bldRes.json()).data.id;

    const unitRes = await page.request.post(`/api/buildings/${bldId}/units`, {
      data: {
        label: '1A',
        floor: 1,
        type: 'family_flat',
        defaultRentPoisha: 1500000,
        electricityMode: 'submeter',
      },
      headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId, Origin: origin },
    });
    const unitId = (await unitRes.json()).data.id;

    const leaseRes = await page.request.post('/api/leases', {
      data: {
        unitId,
        tenantEmail: uniqueEmail('state-tenant'),
        tenantName: 'State Tenant',
        startDate: '2026-01-01',
        monthlyRentPoisha: 1500000,
        depositPoisha: 3000000,
        householdSize: 2,
      },
      headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId, Origin: origin },
    });
    const leaseId = (await leaseRes.json()).data.id;

    // Navigate to /l/tenants where the lease link exists
    await page.goto('/l/tenants');
    await page.locator('h1').waitFor({ state: 'visible' });

    // Delay API responses by 2s
    await page.route('**/api/**', async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });

    await startClsObserver(page);
    const link = page.locator(`a[href="/l/leases/${leaseId}"]`).first();
    await expect(link).toBeVisible();

    const startNav = Date.now();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/l/leases/${leaseId}`), { timeout: 300 });
    expect(Date.now() - startNav).toBeLessThanOrEqual(400);

    const skeleton = page.locator('main [data-skeleton]');
    await expect(skeleton.first()).toBeVisible({ timeout: 300 });
    await expect(page.locator('h1')).toBeVisible({ timeout: 4000 });
    const cls = await getClsScore(page);
    expect(cls).toBeLessThan(0.05);
  });

  /** Landlord with one building and two open maintenance requests (urgent + low), seeded straight into the DB. */
  async function seedLandlordWithRequests(): Promise<{ email: string; password: string; urgentId: string }> {
    await clearRateLimits();
    const landlord = await createVerifiedLandlord();
    let urgentId = '';
    await withOwnerDb(async (db) => {
      const {
        rows: [m],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      const orgId = String(m?.['org_id']);
      const userId = String(m?.['user_id']);
      const {
        rows: [b],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'State Tower', 'Road 3', 'Banani', 'Dhaka', 900, 1, 10, 2) returning id`,
        [orgId],
      );
      const {
        rows: [u],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1800000, 'none') returning id`,
        [orgId, b?.['id']],
      );
      const {
        rows: [l],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-10-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, u?.['id'], userId],
      );
      const rows: Array<[string, string]> = [
        ['urgent', 'Urgent lift stuck'],
        ['low', 'Low priority paint touch-up'],
      ];
      for (const [priority, title] of rows) {
        const {
          rows: [r],
        } = await db.query(
          `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status)
           values ($1, $2, $3, $4, $5, 'other', $6, $7, 'Seeded by states e2e', 'open') returning id`,
          [orgId, b?.['id'], u?.['id'], l?.['id'], userId, priority, title],
        );
        if (priority === 'urgent') urgentId = String(r?.['id']);
      }
    });
    return { ...landlord, urgentId };
  }

  test('check 5: mutation pending - button is disabled and shows progress', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const seeded = await seedLandlordWithRequests();
    await uiLogin(page, seeded.email, seeded.password, /\/l$/);
    await page.goto(`/l/maintenance?request=${seeded.urgentId}`);

    const box = page.getByLabel('Comment');
    await expect(box).toBeVisible();
    await box.fill('Plumber arrives tomorrow');

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/maintenance/*/comments', async (route) => {
      await gate;
      await route.continue();
    });

    const send = page.getByRole('button', { name: 'Send' });
    await expect(send).toBeEnabled();
    await send.click();

    // While the POST is held: disabled, aria-busy, spinner shown (no double submit possible).
    await expect(send).toBeDisabled({ timeout: 300 });
    await expect(send).toHaveAttribute('aria-busy', 'true');
    await expect(send.locator('.spinner')).toBeVisible();

    release();
    await expect(page.getByText('Plumber arrives tomorrow').first()).toBeVisible();
    await expect(send.locator('.spinner')).toHaveCount(0);
  });

  test('check 6: filters - old results stay visible dimmed with aria-busy', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const seeded = await seedLandlordWithRequests();
    const shown = (text: string) => page.getByText(text).locator('visible=true').first();
    await uiLogin(page, seeded.email, seeded.password, /\/l$/);
    await page.goto('/l/maintenance');
    await expect(shown('Urgent lift stuck')).toBeVisible();

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/maintenance?**', async (route) => {
      await gate;
      await route.continue();
    });

    await page.getByLabel('Priority').selectOption('low');

    // Old results remain on screen, dimmed and marked busy, while the filtered request is in flight.
    const refreshing = page.locator('main .is-refreshing[aria-busy="true"]');
    await expect(refreshing).toBeVisible({ timeout: 500 });
    await expect(refreshing.getByText('Urgent lift stuck').locator('visible=true').first()).toBeVisible();
    await expect(page.locator('main [data-skeleton]')).toHaveCount(0);

    release();
    await expect(page.getByText('Urgent lift stuck').locator('visible=true')).toHaveCount(0);
    await expect(shown('Low priority paint touch-up')).toBeVisible();
    await expect(page.locator('main .is-refreshing')).toHaveCount(0);
  });

  test('check 7: pay result page renders without layout shift', async ({ page }) => {
    await signInAs(page, 'tenant');
    await page.route('**/api/payments/sslcommerz/intents/*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: '11111111-1111-1111-1111-111111111111',
          tranId: 'BM-TEST-123456',
          status: 'confirmed',
          amountPoisha: 1500000,
          paymentId: '22222222-2222-2222-2222-222222222222',
          receiptId: '33333333-3333-3333-3333-333333333333',
          receiptNumber: 'REC-2026-0001',
        }),
      });
    });
    await startClsObserver(page);
    await page.goto('/pay/result?tran=BM-TEST-123456');
    await expect(page.getByText('Transaction ID')).toBeVisible();
    const cls = await getClsScore(page);
    expect(cls).toBeLessThan(0.05);
  });

  test('check 8: notifications navigation shows skeleton immediately under slow API and renders with CLS < 0.05', async ({
    page,
  }) => {
    await signInAs(page, 'tenant');
    await page.goto('/t');
    await page.locator('h1').waitFor({ state: 'visible' });

    const bellBtn = page.getByTestId('notification-bell-button').filter({ visible: true }).first();
    await expect(bellBtn).toBeVisible();
    await bellBtn.click();
    await expect(page.getByTestId('notification-bell-popover')).toBeVisible();

    await page.route('**/api/notifications**', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });

    await startClsObserver(page);
    const viewAllLink = page
      .getByTestId('notification-bell-popover')
      .getByRole('link', { name: 'View all', exact: true });
    await viewAllLink.click();

    await expect(page).toHaveURL(/\/notifications$/, { timeout: 300 });
    await expect(page.locator('main [data-skeleton]').first()).toBeVisible({ timeout: 300 });
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible({ timeout: 4000 });
    const cls = await getClsScore(page);
    expect(cls).toBeLessThan(0.05);
  });

  test('check 9: tenant maintenance new request & filter keepPreviousData under slow API', async ({
    page,
  }) => {
    await signInAs(page, 'tenant');
    await page.goto('/t/requests');
    await page.locator('h1').waitFor({ state: 'visible' });
    await expect(page.getByText(/No maintenance requests/i)).toBeVisible();

    // Delay API responses
    await page.route('**/api/**', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });

    // Filtering keeps previous content visible with aria-busy="true" under slow API
    await page.getByRole('button', { name: 'Resolved' }).click();
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible({ timeout: 300 });
    await expect(page.getByText(/No maintenance requests/i)).toBeVisible();

    // Navigate to /t/requests/new and check instant render (skeleton or cached empty lease card) + low CLS
    await startClsObserver(page);
    await page.locator('a[href="/t/requests/new"]').filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/t\/requests\/new$/, { timeout: 300 });
    await expect(page.locator('h1')).toHaveText(/New request/i, { timeout: 300 });
    await expect(
      page
        .locator(
          'main [data-skeleton], [data-testid="request-new-form"], [data-testid="request-new-empty-lease"]',
        )
        .first(),
    ).toBeVisible({ timeout: 300 });
    await expect(page.getByText(/No active lease found/i)).toBeVisible({ timeout: 4000 });
    const cls = await getClsScore(page);
    expect(cls).toBeLessThan(0.05);
  });

  test('check 10: notices building filter keeps previous results dimmed with aria-busy', async ({ page }) => {
    await signInAs(page, 'landlord');
    const meRes = await page.request.get('/api/me');
    const meData = await meRes.json();
    const orgId = meData.data?.memberships?.[0]?.orgId;
    const cookies = await page.context().cookies();
    const csrf = cookies.find((c) => c.name === 'bm_csrf')?.value ?? '';
    const origin = new URL(page.url()).origin;

    const bldRes = await page.request.post('/api/buildings', {
      data: { name: 'Notice Tower', address: 'Road 7', area: 'Banani', city: 'Dhaka' },
      headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId, Origin: origin },
    });
    const bldId = (await bldRes.json()).data.id;

    await page.request.post('/api/notices', {
      data: {
        buildingId: bldId,
        title: 'Filter Test Notice',
        body: 'Visible before filter switch.',
        pinned: false,
      },
      headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId, Origin: origin },
    });

    await page.goto('/l/notices');
    await expect(page.getByText('Filter Test Notice', { exact: true })).toBeVisible();

    await page.route('**/api/notices?*', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });

    await page.getByRole('button', { name: 'Notice Tower', exact: true }).click();
    await expect(page.getByText('Filter Test Notice', { exact: true })).toBeVisible();
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
  });
});

test.describe('V15 move-out states under a slow network', () => {
  test('lease detail shows its skeleton at once; the end-lease preview shows a skeleton, then the breakdown', async ({
    page,
  }) => {
    await clearRateLimits();
    const world = await createLeaseWorld({ depositPoisha: 2400000, unpaidBills: [['2027-01-01', 200000]] });
    await uiLogin(page, world.landlord.email, world.landlord.password, /\/l$/);

    await page.route('**/api/leases/**', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });

    await startClsObserver(page);
    await page.goto(`/l/leases/${world.leaseId}`);
    await expect(page.locator('main [data-skeleton], [data-skeleton]').first()).toBeVisible({
      timeout: 1000,
    });
    await expect(page.getByTestId('end-lease-btn')).toBeVisible({ timeout: 6000 });

    await page.getByTestId('end-lease-btn').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 300 });
    await expect(dialog.locator('[data-skeleton]').first()).toBeVisible({ timeout: 300 });
    await expect(dialog.getByTestId('end-lease-confirm')).toBeDisabled();
    await dialog.getByLabel('Move-out date').fill('2027-02-15');
    await expect(dialog.getByTestId('settlement-breakdown')).toBeVisible({ timeout: 6000 });
    await expect(dialog.getByTestId('end-lease-confirm')).toBeEnabled();
  });

  test('the settlement preview error is shown inline with the confirm button disabled', async ({ page }) => {
    await clearRateLimits();
    const world = await createLeaseWorld();
    await uiLogin(page, world.landlord.email, world.landlord.password, /\/l$/);
    await page.route('**/api/leases/*/settlement-preview*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'INTERNAL', message: 'Something went wrong', requestId: 'req-test' },
        }),
      }),
    );
    await page.goto(`/l/leases/${world.leaseId}`);
    await page.getByTestId('end-lease-btn').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 5000 });
    await expect(dialog.getByTestId('end-lease-confirm')).toBeDisabled();
  });
});
