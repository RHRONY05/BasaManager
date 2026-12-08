import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

/**
 * Cross-tenant and cross-building isolation (V16). Every identifier below is real and lives in somebody
 * else's data; the signed-in user pastes it into the address bar (the UI) or sends it straight to the API.
 * The answer must be "not found" and nothing from the other side may reach the browser: the pages show an
 * error surface, the API answers 404, and the secret strings seeded into the other side never appear.
 */

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

interface Db {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

interface LeaseSide {
  buildingId: string;
  unitId: string;
  leaseId: string;
  tenantUserId: string;
  tenantMembershipId: string;
  tenantEmail: string;
  billId: string;
  paymentId: string;
  receiptId: string;
  requestId: string;
  noticeId: string;
  fileId: string;
  documentId: string;
  /** Strings that exist only on this side and must never be visible to the other. */
  secrets: string[];
}

const id = (row: Record<string, unknown> | undefined, col = 'id'): string => String(row?.[col]);

async function orgOf(
  db: Db,
  email: string,
): Promise<{ orgId: string; userId: string; membershipId: string }> {
  const { rows } = await db.query(
    `select m.org_id, m.user_id, m.id as mid from users u join memberships m on m.user_id = u.id
      where u.email = $1 and m.role = 'landlord'`,
    [email],
  );
  if (!rows[0]) throw new Error(`no landlord ${email}`);
  return { orgId: id(rows[0], 'org_id'), userId: id(rows[0], 'user_id'), membershipId: id(rows[0], 'mid') };
}

/** One building with a unit, a lease and one of everything a lease owns (bill, payment+receipt, request, notice, document). */
async function seedBuilding(db: Db, orgId: string, landlordUserId: string, tag: string): Promise<LeaseSide> {
  const suffix = randomUUID().slice(0, 8);
  const buildingName = `Secret ${tag} Tower ${suffix}`;
  const tenantName = `Secret ${tag} Tenant ${suffix}`;
  const requestTitle = `Secret ${tag} leak ${suffix}`;
  const noticeTitle = `Secret ${tag} notice ${suffix}`;
  const tenantEmail = uniqueEmail(`iso-${tag.toLowerCase()}`);

  const { rows: bld } = await db.query(
    `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
     values ($1, $2, 'Road 9, Banani', 'Banani', 'Dhaka', 900, 1, 10, 5) returning id`,
    [orgId, buildingName],
  );
  const buildingId = id(bld[0]);
  const { rows: unit } = await db.query(
    `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
     values ($1, $2, '3B', 3, 'family_flat', 1200000, 'none') returning id`,
    [orgId, buildingId],
  );
  const unitId = id(unit[0]);
  const { rows: tUser } = await db.query(
    `insert into users (email, password_hash, full_name, email_verified_at) values ($1, $2, $3, now()) returning id`,
    [tenantEmail, HASHED_PW, tenantName],
  );
  const tenantUserId = id(tUser[0]);
  const { rows: tMem } = await db.query(
    `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
    [orgId, tenantUserId],
  );
  const tenantMembershipId = id(tMem[0]);
  const { rows: lease } = await db.query(
    `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
     values ($1, $2, '2026-01-01', 1200000, 0, 'active', $3) returning id`,
    [orgId, unitId, landlordUserId],
  );
  const leaseId = id(lease[0]);
  await db.query(
    `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
    [orgId, leaseId, tenantMembershipId],
  );
  const { rows: bill } = await db.query(
    `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
     values ($1, $2, '2026-02-01', '2026-02-10', 'issued', 1200000, 0, now(), $3) returning id`,
    [orgId, leaseId, landlordUserId],
  );
  const billId = id(bill[0]);
  await db.query(
    `insert into bill_lines (org_id, bill_id, kind, label, amount_poisha) values ($1, $2, 'rent', 'Monthly Rent', 1200000)`,
    [orgId, billId],
  );
  const { rows: pay } = await db.query(
    `insert into payments (org_id, lease_id, amount_poisha, method, status, paid_on, reference, submitted_by, confirmed_by, confirmed_at)
     values ($1, $2, 100000, 'cash', 'confirmed', '2026-02-03', $3, $4, $4, now()) returning id`,
    [orgId, leaseId, `ISO-${suffix}`, landlordUserId],
  );
  const paymentId = id(pay[0]);
  const { rows: rec } = await db.query(
    `insert into receipts (org_id, payment_id, number) values ($1, $2, $3) returning id`,
    [orgId, paymentId, `RCPT-${suffix}`],
  );
  const { rows: req } = await db.query(
    `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, title, description)
     values ($1, $2, $3, $4, $5, 'plumbing', $6, 'Pipe burst behind the wall') returning id`,
    [orgId, buildingId, unitId, leaseId, tenantUserId, requestTitle],
  );
  const { rows: notice } = await db.query(
    `insert into notices (org_id, building_id, title, body, created_by) values ($1, $2, $3, 'Water off at noon', $4) returning id`,
    [orgId, buildingId, noticeTitle, landlordUserId],
  );
  const { rows: file } = await db.query(
    `insert into files (org_id, provider, public_id, resource_type, format, mime, size_bytes, sha256, kind, uploaded_by)
     values ($1, 'local', $2, 'image', 'png', 'image/png', 70, $3, 'document', $4) returning id`,
    [orgId, `iso/${suffix}.png`, randomUUID().replace(/-/g, ''), landlordUserId],
  );
  const fileId = id(file[0]);
  const { rows: doc } = await db.query(
    `insert into documents (org_id, lease_id, kind, file_id, uploaded_by) values ($1, $2, 'agreement', $3, $4) returning id`,
    [orgId, leaseId, fileId, landlordUserId],
  );
  return {
    buildingId,
    unitId,
    leaseId,
    tenantUserId,
    tenantMembershipId,
    tenantEmail,
    billId,
    paymentId,
    receiptId: id(rec[0]),
    requestId: id(req[0]),
    noticeId: id(notice[0]),
    fileId,
    documentId: id(doc[0]),
    secrets: [buildingName, tenantName, requestTitle, noticeTitle, `RCPT-${suffix}`, `ISO-${suffix}`],
  };
}

async function csrfHeaders(page: Page, orgId: string): Promise<Record<string, string>> {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((c) => c.name === 'bm_csrf')?.value ?? '';
  return { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId, Origin: 'http://localhost:4173' };
}

/**
 * Waits until the page has finished loading its data. Not `networkidle`: the app keeps a Socket.io long-poll open
 * whenever the websocket upgrade is not available, so the network never goes idle. Skeletons gone is the real signal.
 */
/**
 * Waits until the page has really rendered before the leak check: its h1 (or an error alert), and for a list page
 * also a row, card or empty state. Only then "no skeleton left" means the data arrived, not that the fetch has not
 * started yet.
 */
async function settle(page: Page, kind: 'page' | 'list' = 'page'): Promise<void> {
  await page.waitForLoadState('load');
  // Mobile layouts keep a desktop h1 in the DOM but hidden, so only a visible one counts.
  const heading = page.locator('h1:visible, [role="alert"]:visible');
  await expect(heading.first()).toBeVisible({ timeout: 15_000 });
  if (kind === 'list') {
    // A row (table, list or request row), a card (lists and the cards that hold their empty states), a section
    // heading or an alert.
    const content = page
      .locator('main')
      .locator('tbody tr, li, article, .card, .list-row, .req-row, h2, h3, [role="alert"]')
      .filter({ visible: true });
    await expect(content.first()).toBeVisible({ timeout: 15_000 });
  }
  await expect(page.locator('[data-skeleton]')).toHaveCount(0, { timeout: 15_000 });
}

/** Pastes `path` into the browser and asserts: an error surface is shown and none of `secrets` is on the page. */
async function expectPageHidden(page: Page, path: string, secrets: string[]): Promise<void> {
  await page.goto(path);
  await settle(page);
  const alert = page.getByRole('alert').or(page.getByRole('heading', { name: /not found/i }));
  const redirected = !new URL(page.url()).pathname.startsWith(
    path.split('?')[0]!.split('/').slice(0, 3).join('/'),
  );
  if (!redirected) await expect(alert.first(), `error surface on ${path}`).toBeVisible();
  const text = await page.locator('body').innerText();
  for (const s of secrets) expect(text, `${path} leaked "${s}"`).not.toContain(s);
}

/** Sends `method path` with the signed-in session and asserts a plain 404 with none of `secrets` in the body. */
async function expectApiHidden(
  api: APIRequestContext,
  headers: Record<string, string>,
  method: 'GET' | 'DELETE',
  path: string,
  secrets: string[],
  allowed: number[] = [404],
): Promise<void> {
  const res = method === 'GET' ? await api.get(path, { headers }) : await api.delete(path, { headers });
  const body = await res.text();
  expect(allowed, `${method} ${path} -> ${res.status()}: ${body.slice(0, 200)}`).toContain(res.status());
  for (const s of secrets) expect(body, `${method} ${path} leaked "${s}"`).not.toContain(s);
}

/** The GET endpoints pasted by the outsider; the owner's session must get a 2xx on every one of them (202 = receipt rendering). */
const apiGetPaths = (side: LeaseSide): string[] => [
  `/api/buildings/${side.buildingId}`,
  `/api/buildings/${side.buildingId}/units`,
  `/api/leases/${side.leaseId}`,
  `/api/leases/${side.leaseId}/documents`,
  `/api/bills/${side.billId}`,
  `/api/receipts/${side.receiptId}/download`,
  `/api/maintenance/${side.requestId}`,
  `/api/files/${side.fileId}/url`,
  `/api/files/${side.fileId}/url?variant=thumb`,
];

/** The owner's session reads the same path successfully: proves the 404s above are isolation, not a broken path. */
async function expectApiVisible(
  api: APIRequestContext,
  headers: Record<string, string>,
  path: string,
): Promise<void> {
  const res = await api.get(path, { headers });
  expect(
    res.status(),
    `owner GET ${path} -> ${res.status()}: ${(await res.text()).slice(0, 200)}`,
  ).toBeLessThan(300);
  expect(res.status()).toBeGreaterThanOrEqual(200);
}

test.beforeEach(async () => {
  await clearRateLimits();
});

test.describe('Isolation (V16)', () => {
  test('landlord of org B pastes org A URLs: error surface, 404s, no data', async ({ page, browser }) => {
    test.setTimeout(120_000);
    const a = await createVerifiedLandlord({ orgName: 'Isolation Org A' });
    const b = await createVerifiedLandlord({ orgName: 'Isolation Org B' });
    const { orgA, orgB, side } = await withOwnerDb(async (db) => {
      const oa = await orgOf(db, a.email);
      const ob = await orgOf(db, b.email);
      return { orgA: oa, orgB: ob, side: await seedBuilding(db, oa.orgId, oa.userId, 'A') };
    });

    await uiLogin(page, b.email, b.password, /\/l$/);

    // 1. The pages, by pasted address.
    for (const path of [
      `/l/buildings/${side.buildingId}`,
      `/l/leases/${side.leaseId}`,
      `/l/bills/${side.billId}`,
      `/l/tenants/${side.tenantMembershipId}`,
      `/l/tenants/${side.tenantUserId}`,
      `/l/maintenance?request=${side.requestId}`,
    ]) {
      await expectPageHidden(page, path, side.secrets);
    }
    // Org B's own lists show nothing of org A.
    for (const path of ['/l/buildings', '/l/tenants', '/l/maintenance', '/l/notices', '/l/payments']) {
      await page.goto(path);
      await settle(page, 'list');
      const text = await page.locator('body').innerText();
      for (const s of side.secrets) expect(text, `${path} leaked "${s}"`).not.toContain(s);
    }

    // 2. The API, with B's session: every id is a 404 and the body carries nothing.
    const headers = await csrfHeaders(page, orgB.orgId);
    const api = page.request;
    for (const path of apiGetPaths(side)) {
      await expectApiHidden(api, headers, 'GET', path, side.secrets);
    }
    for (const path of [`/api/notices/${side.noticeId}`, `/api/documents/${side.documentId}`]) {
      await expectApiHidden(api, headers, 'DELETE', path, side.secrets);
    }
    // Lists are scoped: org A's notices are not in B's, and asking for org A's building returns nothing.
    const list = await api.get(`/api/notices?buildingId=${side.buildingId}`, { headers });
    expect(await list.text()).not.toContain(side.noticeId);
    // Claiming to act inside org A with B's session is refused, not honoured.
    const claim = await csrfHeaders(page, orgA.orgId);
    for (const path of [`/api/buildings/${side.buildingId}`, `/api/leases/${side.leaseId}`]) {
      await expectApiHidden(api, claim, 'GET', path, side.secrets, [401, 403, 404]);
    }

    // Positive control: org A's own landlord, in a second browser context, reads every one of those URLs and
    // sees the building page.
    const ownerContext = await browser.newContext();
    try {
      const ownerPage = await ownerContext.newPage();
      await uiLogin(ownerPage, a.email, a.password, /\/l$/);
      const ownerHeaders = await csrfHeaders(ownerPage, orgA.orgId);
      for (const path of apiGetPaths(side)) await expectApiVisible(ownerPage.request, ownerHeaders, path);
      await ownerPage.goto(`/l/buildings/${side.buildingId}`);
      await expect(ownerPage.getByText(side.secrets[0]!).first()).toBeVisible();
    } finally {
      await ownerContext.close();
    }

    // The deleted-looking rows are all still there: nothing above changed org A's data.
    const survived = await withOwnerDb(async (db) => {
      const n = await db.query(
        `select (select count(*) from notices where id = $1) as n, (select count(*) from documents where id = $2) as d`,
        [side.noticeId, side.documentId],
      );
      return n.rows[0];
    });
    expect(Number(survived?.['n'])).toBe(1);
    expect(Number(survived?.['d'])).toBe(1);
  });

  test('tenant of lease A pastes lease B URLs (same organisation): not found, no data', async ({ page }) => {
    test.setTimeout(120_000);
    const landlord = await createVerifiedLandlord({ orgName: 'Isolation Tenants Org' });
    const { org, one, two } = await withOwnerDb(async (db) => {
      const o = await orgOf(db, landlord.email);
      return {
        org: o,
        one: await seedBuilding(db, o.orgId, o.userId, 'One'),
        two: await seedBuilding(db, o.orgId, o.userId, 'Two'),
      };
    });

    await uiLogin(page, one.tenantEmail, GOOD_PASSWORD, /\/t$/);

    for (const path of [`/t/bills/${two.billId}`, `/t/requests/${two.requestId}`]) {
      await expectPageHidden(page, path, two.secrets);
    }
    await page.goto('/t/lease');
    await settle(page);
    const own = await page.locator('body').innerText();
    for (const s of two.secrets) expect(own, `/t/lease leaked "${s}"`).not.toContain(s);

    const headers = await csrfHeaders(page, org.orgId);
    const api = page.request;
    for (const path of apiGetPaths(two)) {
      await expectApiHidden(api, headers, 'GET', path, two.secrets, [403, 404]);
    }
    await expectApiHidden(
      api,
      headers,
      'DELETE',
      `/api/documents/${two.documentId}`,
      two.secrets,
      [403, 404],
    );
    await expectApiHidden(api, headers, 'DELETE', `/api/notices/${two.noticeId}`, two.secrets, [403, 404]);

    // Positive control: the same paths for the tenant's own lease succeed (a tenant never lists a building's units,
    // so that one path is the single exception), and the tenant's own bill page shows.
    for (const path of apiGetPaths(one).filter((x) => !x.endsWith('/units'))) {
      await expectApiVisible(api, headers, path);
    }
    await page.goto(`/t/bills/${one.billId}`);
    await expect(page.getByRole('heading').first()).toBeVisible();
  });

  test('caretaker of building 1 pastes building 2 URLs (same organisation): not found, no data', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const landlord = await createVerifiedLandlord({ orgName: 'Isolation Caretaker Org' });
    const caretakerEmail = uniqueEmail('iso-caretaker');
    const { org, one, two } = await withOwnerDb(async (db) => {
      const o = await orgOf(db, landlord.email);
      const first = await seedBuilding(db, o.orgId, o.userId, 'One');
      const second = await seedBuilding(db, o.orgId, o.userId, 'Two');
      const { rows: u } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Jamal Caretaker', now()) returning id`,
        [caretakerEmail, HASHED_PW],
      );
      const { rows: m } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [o.orgId, id(u[0])],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [o.orgId, id(m[0]), first.buildingId],
      );
      return { org: o, one: first, two: second };
    });

    await uiLogin(page, caretakerEmail, GOOD_PASSWORD, /\/c$/);

    await expectPageHidden(page, `/c/maintenance?request=${two.requestId}`, two.secrets);
    for (const path of ['/c', '/c/billing', '/c/payments', '/c/maintenance', '/c/notices']) {
      await page.goto(path);
      await settle(page, 'list');
      const text = await page.locator('body').innerText();
      for (const s of two.secrets) expect(text, `${path} leaked "${s}"`).not.toContain(s);
    }
    // Landlord-only pages bounce a caretaker away before any building 2 data is asked for.
    for (const path of [`/l/buildings/${two.buildingId}`, `/l/leases/${two.leaseId}`]) {
      await page.goto(path);
      await settle(page);
      expect(new URL(page.url()).pathname, `${path} must not stay on a landlord page`).not.toMatch(/^\/l\//);
    }

    const headers = await csrfHeaders(page, org.orgId);
    const api = page.request;
    for (const path of apiGetPaths(two)) {
      await expectApiHidden(api, headers, 'GET', path, two.secrets, [403, 404]);
    }
    await expectApiHidden(api, headers, 'DELETE', `/api/notices/${two.noticeId}`, two.secrets, [403, 404]);
    const notices = await api.get(`/api/notices?buildingId=${two.buildingId}`, { headers });
    expect(await notices.text()).not.toContain(two.noticeId);

    // Positive control: the same paths for the caretaker's own building succeed.
    // (A caretaker has no access to lease documents or their files by design: the API answers 404 for the role, so those
    // paths are left out.)
    for (const path of apiGetPaths(one).filter(
      (x) => !x.endsWith('/documents') && !x.includes('/api/files/'),
    )) {
      await expectApiVisible(api, headers, path);
    }
  });
});
