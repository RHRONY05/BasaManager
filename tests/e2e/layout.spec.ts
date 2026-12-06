import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { auditLayout } from '../helpers/layout-audit';
import { ROUTE_PATHS } from '../../apps/web/src/lib/router/preload';
import { STRESS_BUILDING, STRESS_IDS, STRESS_NAMES } from '../fixtures/stress';
import {
  GOOD_PASSWORD,
  apiContext,
  clearRateLimits,
  createPlatformAdmin,
  createVerifiedLandlord,
  csrfOf,
  insertInvite,
  uiLogin,
  uniqueEmail,
  waitForMail,
  tokenFromMail,
  withOwnerDb,
} from '../helpers/e2e-auth';
import { createLeaseWorld } from '../helpers/e2e-lease';

/**
 * Every routed page, taken from the one list the router is tested against (ROUTE_PATHS), so a new page
 * cannot be forgotten. Plus the 404 page, which is not a listed route.
 */
const ROUTES = [...ROUTE_PATHS, '/does-not-exist'].map((path) => ({ path, name: path }));

const WIDTHS = [320, 360, 390, 414, 768, 1440];
const COLOR_SCHEMES = ['light', 'dark'] as const;
const LOCALES = ['en', 'en-XA'] as const;

test.describe('Layout Audit Specs', () => {
  for (const route of ROUTES) {
    test.describe(route.name, () => {
      for (const width of WIDTHS) {
        for (const colorScheme of COLOR_SCHEMES) {
          for (const lng of LOCALES) {
            test(`audit ${width}px ${colorScheme} lng=${lng}`, async ({ page }) => {
              await page.emulateMedia({ colorScheme });
              await page.setViewportSize({ width, height: 844 });

              const targetUrl = lng === 'en-XA' ? `${route.path}?lng=en-XA` : route.path;
              await page.goto(targetUrl);
              await page.locator('h1').waitFor({ state: 'visible' });
              await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback

              const violations = await auditLayout(page);
              if (violations.length > 0) {
                console.error(
                  `Layout violations on ${route.path} (${width}px, ${colorScheme}, ${lng}):`,
                  JSON.stringify(violations, null, 2),
                );
              }
              expect(violations).toEqual([]);
            });
          }
        }
      }
    });
  }
});

/**
 * Auth pages in their stress states (V5): long names, an unbroken 40-character email local part, the
 * Bangla name, visible validation errors, the server error banner and the success cards. The empty
 * pages are already audited above through ROUTE_PATHS; these are the states that overflow in practice.
 */
const AUTH_WIDTHS = [320, 360, 390, 414, 768];
const LONG_EMAIL = `${STRESS_IDS.unbroken40Char.toLowerCase()}@e2e.test`;

interface AuthScenario {
  name: string;
  /** Puts the page into the state to audit. `lng` is already in the URL where the page reads it. */
  setup: (page: Page, lngQuery: string) => Promise<void>;
}

const submit = (page: Page) => page.locator('main button[type="submit"]').first();

let stressInviteToken = '';
let stressLandlord: { email: string; password: string } | null = null;

const AUTH_SCENARIOS: AuthScenario[] = [
  {
    name: 'login with server error banner',
    setup: async (page, q) => {
      await page.goto(`/login${q}`);
      await page.locator('#email').fill(LONG_EMAIL);
      await page.locator('#password').fill('Wrong-Password-123');
      await submit(page).click();
      await page.getByRole('alert').first().waitFor();
    },
  },
  {
    name: 'login with validation errors',
    setup: async (page, q) => {
      await page.goto(`/login${q}`);
      await submit(page).click();
      await page.locator('#email-error').waitFor();
    },
  },
  {
    name: 'signup with stress values and validation errors',
    setup: async (page, q) => {
      await page.goto(`/signup${q}`);
      await page.locator('#fullName').fill(STRESS_NAMES[1]);
      await page.locator('#email').fill(LONG_EMAIL);
      await page.locator('#password').fill('short');
      await page.locator('#orgName').fill(STRESS_BUILDING);
      await submit(page).click();
      await page.locator('#password-error').waitFor();
    },
  },
  {
    name: 'signup check-your-email card with long address',
    setup: async (page, q) => {
      await page.goto(`/signup${q}`);
      await page.locator('#fullName').fill(STRESS_NAMES[0]);
      await page.locator('#email').fill(uniqueEmail(STRESS_IDS.unbroken40Char.toLowerCase()));
      await page.locator('#password').fill(GOOD_PASSWORD);
      await page.locator('#orgName').fill(STRESS_BUILDING);
      await submit(page).click();
      await page.getByRole('heading').first().waitFor();
      await page.locator('main button[type="button"]').first().waitFor();
    },
  },
  {
    name: 'forgot password sent card',
    setup: async (page, q) => {
      await page.goto(`/forgot-password${q}`);
      await page.locator('#email').fill(LONG_EMAIL);
      await submit(page).click();
      await page.locator('main a[href="/login"]').waitFor();
    },
  },
  {
    name: 'forgot password validation error',
    setup: async (page, q) => {
      await page.goto(`/forgot-password${q}`);
      await submit(page).click();
      await page.locator('#email-error').waitFor();
    },
  },
  {
    name: 'reset password with expired link banner',
    setup: async (page, q) => {
      const sep = q ? '&' : '?';
      await page.goto(`/reset-password${q}${sep}token=not-a-real-token`);
      await page.locator('#password').fill(`${STRESS_IDS.unbroken40Char}-Aa1`);
      await submit(page).click();
      await page.getByRole('alert').first().waitFor();
    },
  },
  {
    name: 'reset password validation error',
    setup: async (page, q) => {
      const sep = q ? '&' : '?';
      await page.goto(`/reset-password${q}${sep}token=not-a-real-token`);
      await page.locator('#password').fill('short');
      await submit(page).click();
      await page.locator('#password-error').waitFor();
    },
  },
  {
    name: 'invite with stress organisation name',
    setup: async (page, q) => {
      await page.goto(`/invite/${stressInviteToken}${q}`);
      await page.locator('#fullName').fill(STRESS_NAMES[2]);
      await page.locator('#password').fill('short');
      await submit(page).click();
      await page.locator('#password-error').waitFor();
    },
  },
  {
    name: 'invite with unknown token',
    setup: async (page, q) => {
      await page.goto(`/invite/unknown-token${q}`);
      await page.getByRole('alert').waitFor();
    },
  },
  {
    name: 'account page with stress profile',
    setup: async (page, q) => {
      await uiLogin(page, stressLandlord!.email, stressLandlord!.password);
      await page.goto(`/account${q}`);
      await page.locator('#sessions').waitFor();
      await page.locator('#notifications').waitFor();
      await page.locator('#currentPassword').fill('x');
      await page.locator('#newPassword').fill('short');
      await page.locator('#password button[type="submit"]').click();
      await page.locator('#new-password-error').waitFor();
    },
  },
  {
    name: 'notifications page with stress content',
    setup: async (page, q) => {
      await uiLogin(page, stressLandlord!.email, stressLandlord!.password);
      await page.route('**/api/notifications?*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                orgId: null,
                type: 'bill.issued',
                title: `${STRESS_BUILDING} — ${STRESS_NAMES[0]}`,
                body: `Monthly bill issued for ${STRESS_IDS.unbroken40Char} (৳1,25,00,000)`,
                link: '/l/billing',
                readAt: null,
                createdAt: new Date().toISOString(),
              },
              {
                id: '22222222-2222-4222-8222-222222222222',
                orgId: null,
                type: 'payment.confirmed',
                title: 'Payment confirmed',
                body: 'Receipt BM-2026-000123 is ready to download.',
                link: '/l/payments',
                readAt: new Date().toISOString(),
                createdAt: new Date().toISOString(),
              },
            ],
            page: { nextCursor: null },
          }),
        });
      });
      await page.goto(`/notifications${q}`);
      await page.locator('h1').waitFor();
      await page.locator('[data-testid="notification-row-11111111-1111-4111-8111-111111111111"]').waitFor();
    },
  },
];

test.describe('Auth pages layout (stress states)', () => {
  test.beforeAll(async () => {
    const landlord = await createVerifiedLandlord({
      fullName: STRESS_NAMES[0],
      email: uniqueEmail(STRESS_IDS.unbroken40Char.toLowerCase()),
      orgName: STRESS_BUILDING,
    });
    stressLandlord = landlord;
    stressInviteToken = await insertInvite(landlord.email, uniqueEmail('invitee'), 'caretaker');
  });

  test.beforeEach(async () => {
    await clearRateLimits();
  });

  for (const scenario of AUTH_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: AUTH_WIDTHS[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of AUTH_WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});

test.describe('V7 Lease & tenant pages layout (stress states)', () => {
  let llUser: { email: string; password: string };
  let tenantUser: { email: string; password: string };
  let leaseId = '';
  let membershipId = '';
  let bldId = '';

  test.beforeAll(async () => {
    llUser = await createVerifiedLandlord({
      fullName: STRESS_NAMES[0],
      email: uniqueEmail('stress-landlord'),
      orgName: STRESS_BUILDING,
    });

    const ctx = await apiContext();
    try {
      const loginRes = await ctx.post('/api/auth/login', {
        data: { email: llUser.email, password: llUser.password },
      });
      expect(loginRes.status()).toBe(200);

      const csrf = await csrfOf(ctx);
      const meRes = await ctx.get('/api/me');
      const meData = await meRes.json();
      const orgId = meData.data?.memberships?.[0]?.orgId;
      expect(orgId).toBeTruthy();

      const bldRes = await ctx.post('/api/buildings', {
        data: {
          name: STRESS_BUILDING,
          address: 'Road 11, Block D, Banani, Dhaka',
          area: 'Banani',
          city: 'Dhaka',
        },
        headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId },
      });
      expect(bldRes.status()).toBe(201);
      bldId = (await bldRes.json()).data.id;

      const unitRes = await ctx.post(`/api/buildings/${bldId}/units`, {
        data: {
          label: '5A',
          floor: 5,
          type: 'family_flat',
          defaultRentPoisha: 2500000,
          electricityMode: 'submeter',
        },
        headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId },
      });
      expect(unitRes.status()).toBe(201);
      const unitId = (await unitRes.json()).data.id;

      const tenantEmail = uniqueEmail('stress-tenant');
      const leaseRes = await ctx.post('/api/leases', {
        data: {
          unitId,
          tenantEmail,
          tenantName: STRESS_NAMES[1],
          startDate: '2026-01-01',
          monthlyRentPoisha: 2500000,
          depositPoisha: 5000000,
          householdSize: 4,
          charges: [
            { name: 'Generator & Security', amountPoisha: 120000 },
            { name: 'Common Water & Cleaning', amountPoisha: 80000 },
          ],
        },
        headers: { 'X-CSRF-Token': csrf, 'X-Org-Id': orgId },
      });
      expect(leaseRes.status()).toBe(201);
      leaseId = (await leaseRes.json()).data.id;

      const mailBody = await waitForMail(tenantEmail, /invit/i);
      const inviteToken = tokenFromMail(mailBody, '/invite');
      const tenantCtx = await apiContext();
      try {
        const acceptRes = await tenantCtx.post(`/api/invites/${inviteToken}/accept`, {
          data: { fullName: STRESS_NAMES[1], password: GOOD_PASSWORD },
        });
        expect(acceptRes.status()).toBe(200);
      } finally {
        await tenantCtx.dispose();
      }
      tenantUser = { email: tenantEmail, password: GOOD_PASSWORD };

      const memRows = await withOwnerDb(async (db) => {
        const r = await db.query(
          `select m.id from memberships m join users u on u.id=m.user_id where u.email=$1 and m.org_id=$2`,
          [tenantEmail, orgId],
        );
        return r.rows as { id: string }[];
      });
      membershipId = memRows[0]!.id;
    } finally {
      await ctx.dispose();
    }
  });

  const LEASE_SCENARIOS = [
    {
      name: 'lease detail page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/leases/${leaseId}${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenant history page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/tenants/${membershipId}${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenant portal active lease with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tenantUser.email, tenantUser.password, /\/t$/);
        await page.goto(`/t/lease${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenants directory list with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/tenants${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'create lease stepper dialog with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/leases/new${q}`);
        await page.locator('h2').waitFor();
      },
    },
  ];

  for (const scenario of LEASE_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: AUTH_WIDTHS[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of AUTH_WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});

test.describe('V9 Payment pages layout (stress states)', () => {
  let llUser: { email: string; password: string };
  let ctUser: { email: string; password: string };
  let tUser: { email: string; password: string };
  let billId = '';

  test.beforeAll(async () => {
    llUser = await createVerifiedLandlord({
      fullName: STRESS_NAMES[0],
      email: uniqueEmail('stress-ll-pay'),
      orgName: STRESS_BUILDING,
    });

    const HASHED_PW =
      '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

    const ctEmail = uniqueEmail('stress-ct-pay');
    const tEmail = uniqueEmail('stress-t-pay');

    let orgId = '';
    let bldId = '';
    let leaseId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [llUser.email],
      );
      orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city)
         values ($1, $2, 'Road 11, Block D, Banani, Dhaka', 'Banani', 'Dhaka') returning id`,
        [orgId, STRESS_BUILDING],
      );
      bldId = bld.id;

      const {
        rows: [u],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 2500000, 'submeter') returning id`,
        [orgId, bldId],
      );
      const unitId = u.id;

      const {
        rows: [ct],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Kashem Caretaker', now()) returning id`,
        [ctEmail, HASHED_PW],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status)
         values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ct.id],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id)
         values ($1, $2, $3)`,
        [orgId, ctMem.id, bldId],
      );

      const {
        rows: [tenant],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, $3, now()) returning id`,
        [tEmail, HASHED_PW, STRESS_NAMES[1]],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status)
         values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tenant.id],
      );

      const {
        rows: [l],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 2500000, 5000000, 'active', $3) returning id`,
        [orgId, unitId, landlordUserId],
      );
      leaseId = l.id;

      await db.query(`insert into lease_tenants (org_id, lease_id, membership_id) values ($1, $2, $3)`, [
        orgId,
        leaseId,
        tMem.id,
      ]);

      const {
        rows: [b],
      } = await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha)
         values ($1, $2, '2026-03-01', '2026-03-10', 'issued', 2500000, 0) returning id`,
        [orgId, leaseId],
      );
      billId = b.id;

      // Sample claim and confirmed payment
      const claimRef = `BKASH-CLAIM-${Date.now()}`;
      await db.query(
        `insert into payments (org_id, lease_id, amount_poisha, method, status, paid_on, reference, submitted_by)
         values ($1, $2, 1000000, 'bkash', 'pending_claim', '2026-03-05', $3, $4)`,
        [orgId, leaseId, claimRef, tenant.id],
      );
      const cashRef = `Cash ref ${Date.now()}`;
      const {
        rows: [pay],
      } = await db.query(
        `insert into payments (org_id, lease_id, amount_poisha, method, status, paid_on, reference, submitted_by, confirmed_by, confirmed_at)
         values ($1, $2, 1500000, 'cash', 'confirmed', '2026-03-02', $3, $4, $4, now()) returning id`,
        [orgId, leaseId, cashRef, landlordUserId],
      );
      await db.query(
        `insert into receipts (org_id, payment_id, number, status)
         values ($1, $2, 'BM-2026-000001', 'valid')`,
        [orgId, pay.id],
      );
    });

    ctUser = { email: ctEmail, password: GOOD_PASSWORD };
    tUser = { email: tEmail, password: GOOD_PASSWORD };
  });

  const PAYMENT_SCENARIOS = [
    {
      name: 'landlord payments page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/payments${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'caretaker payments page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, ctUser.email, ctUser.password, /\/c$/);
        await page.goto(`/c/payments${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenant bill detail page with payments section',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t/bills/${billId}${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenant pay result page with confirmed payment',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.route('**/api/payments/sslcommerz/intents/*', async (route) => {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              data: {
                id: '11111111-1111-1111-1111-111111111111',
                tranId: 'BM-2026-999999',
                status: 'confirmed',
                amountPoisha: 1500000,
                paymentId: '22222222-2222-2222-2222-222222222222',
                receiptId: '33333333-3333-3333-3333-333333333333',
                receiptNumber: 'REC-2026-0001',
              },
            }),
          });
        });
        const url = q ? `/pay/result?tran=BM-2026-999999&${q.slice(1)}` : '/pay/result?tran=BM-2026-999999';
        await page.goto(url);
        await page.locator('h1').waitFor();
      },
    },
  ];

  for (const scenario of PAYMENT_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: AUTH_WIDTHS[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of AUTH_WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});

test.describe('V12 Maintenance pages layout (stress states)', () => {
  let llUser: { email: string; password: string };
  let ctUser: { email: string; password: string };
  let tUser: { email: string; password: string };
  let resolvedReqId = '';

  test.beforeAll(async () => {
    llUser = await createVerifiedLandlord({
      fullName: STRESS_NAMES[0],
      email: uniqueEmail('stress-ll-maint'),
      orgName: STRESS_BUILDING,
    });

    const HASHED_PW =
      '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';
    const ctEmail = uniqueEmail('stress-ct-maint');
    const tEmail = uniqueEmail('stress-t-maint');

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [llUser.email],
      );
      const orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city)
         values ($1, $2, 'Road 11, Block D, Banani, Dhaka', 'Banani', 'Dhaka') returning id`,
        [orgId, STRESS_BUILDING],
      );
      const bldId = String(bld['id']);

      const {
        rows: [u],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 2500000, 'submeter') returning id`,
        [orgId, bldId],
      );
      const unitId = String(u['id']);

      const {
        rows: [ct],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, $3, now()) returning id`,
        [ctEmail, HASHED_PW, STRESS_NAMES[0]],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status)
         values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ct['id']],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], bldId],
      );

      const {
        rows: [tenant],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, $3, now()) returning id`,
        [tEmail, HASHED_PW, STRESS_NAMES[1]],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status)
         values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tenant['id']],
      );

      const {
        rows: [l],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 2500000, 5000000, 'active', $3) returning id`,
        [orgId, unitId, landlordUserId],
      );
      const leaseId = String(l['id']);
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, leaseId, tMem['id']],
      );

      const {
        rows: [r1],
      } = await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to, resolved_at)
         values ($1, $2, $3, $4, $5, 'plumbing', 'urgent', $6, $7, 'resolved', $8, now()) returning id`,
        [
          orgId,
          bldId,
          unitId,
          leaseId,
          tenant['id'],
          `Water pipe leaking continuously under kitchen cabinet (${STRESS_IDS.unbroken40Char})`,
          `${STRESS_NAMES[1]} reported continuous leak in ${STRESS_BUILDING}.`,
          ctMem['id'],
        ],
      );
      resolvedReqId = String(r1['id']);

      await db.query(
        `insert into maintenance_events (org_id, request_id, actor_id, kind, to_status, body)
         values ($1, $2, $3, 'created', 'open', null), ($1, $2, $4, 'status', 'resolved', 'Pipe joint sealed')`,
        [orgId, resolvedReqId, tenant['id'], ct['id']],
      );
    });

    ctUser = { email: ctEmail, password: GOOD_PASSWORD };
    tUser = { email: tEmail, password: GOOD_PASSWORD };
  });

  const MAINT_SCENARIOS: Array<{
    name: string;
    widths: number[];
    setup: (page: Page, q: string) => Promise<void>;
  }> = [
    {
      name: 'landlord maintenance board and list',
      widths: [...AUTH_WIDTHS, 768, 1440],
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/maintenance${q}`);
        await page.locator('h1').waitFor();
        // The default "Active" view hides resolved requests; open the Resolved tab so the date label is audited.
        // Locale-independent: the 5th chip is Resolved (en-XA pseudo-localises the label). Chips exist on mobile only.
        const resolvedChip = page.locator('.chips button').nth(4);
        await resolvedChip.waitFor({ state: 'attached' });
        if (await resolvedChip.isVisible()) await resolvedChip.click();
        await page
          .locator(
            `[data-testid="request-row-${resolvedReqId}"], [data-testid="request-card-${resolvedReqId}"]`,
          )
          .filter({ visible: true })
          .first()
          .waitFor();
      },
    },
    {
      name: 'landlord maintenance detail drawer on mobile',
      widths: [320, 360, 390, 414],
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        const sep = q ? '&' : '?';
        await page.goto(`/l/maintenance${q}${sep}request=${resolvedReqId}`);
        await page.locator('#drawer-request-title').waitFor();
      },
    },
    {
      name: 'caretaker today page with assigned requests',
      widths: [...AUTH_WIDTHS, 1440],
      setup: async (page: Page, q: string) => {
        await uiLogin(page, ctUser.email, ctUser.password, /\/c$/);
        await page.goto(`/c${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenant requests list page',
      widths: [...AUTH_WIDTHS, 1440],
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t/requests${q}`);
        await page.locator('h1').waitFor();
      },
    },
    {
      name: 'tenant new request focused flow',
      widths: [...AUTH_WIDTHS, 1440],
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t/requests/new${q}`);
        await page.locator('h1').waitFor();
        await page.locator('#req-title').waitFor();
      },
    },
    {
      name: 'tenant request detail resolved state',
      widths: [...AUTH_WIDTHS, 1440],
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t/requests/${resolvedReqId}${q}`);
        await page.locator('h1').waitFor();
        await page.getByTestId('resolved-action-banner').waitFor();
      },
    },
  ];

  for (const scenario of MAINT_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: scenario.widths[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of scenario.widths) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});

test.describe('V13 Notices & Documents layout (stress states)', () => {
  let llUser: { email: string; password: string };
  let ctUser: { email: string; password: string };
  let tUser: { email: string; password: string };
  let bldId = '';
  let leaseId = '';

  test.beforeAll(async () => {
    llUser = await createVerifiedLandlord({
      fullName: STRESS_NAMES[0],
      email: uniqueEmail('stress-ll-v13'),
      orgName: STRESS_BUILDING,
    });

    const HASHED_PW =
      '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';
    const ctEmail = uniqueEmail('stress-ct-v13');
    const tEmail = uniqueEmail('stress-t-v13');

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [llUser.email],
      );
      const orgId = String(orgRow['org_id']);
      const landlordUserId = String(orgRow['user_id']);

      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city)
         values ($1, $2, 'Road 11, Block D, Banani, Dhaka', 'Banani', 'Dhaka') returning id`,
        [orgId, STRESS_BUILDING],
      );
      bldId = String(bld.id);

      const {
        rows: [u],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 2500000, 'submeter') returning id`,
        [orgId, bldId],
      );

      const {
        rows: [ct],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, $3, now()) returning id`,
        [ctEmail, HASHED_PW, STRESS_NAMES[0]],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status)
         values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ct.id],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem.id, bldId],
      );

      const {
        rows: [tenant],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, $3, now()) returning id`,
        [tEmail, HASHED_PW, STRESS_NAMES[1]],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status)
         values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tenant.id],
      );

      const {
        rows: [l],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 2500000, 5000000, 'active', $3) returning id`,
        [orgId, u.id, landlordUserId],
      );
      leaseId = String(l.id);

      await db.query(`insert into lease_tenants (org_id, lease_id, membership_id) values ($1, $2, $3)`, [
        orgId,
        leaseId,
        tMem.id,
      ]);

      await db.query(
        `insert into notices (org_id, building_id, title, body, pinned, created_by)
         values ($1, $2, $3, $4, true, $5)`,
        [
          orgId,
          bldId,
          `${STRESS_BUILDING} — ${STRESS_NAMES[0]}`,
          `Urgent notice reference ${STRESS_IDS.unbroken40Char} for all flats.`,
          landlordUserId,
        ],
      );

      const {
        rows: [fileRow],
      } = await db.query(
        `insert into files (org_id, provider, public_id, resource_type, format, mime, size_bytes, sha256, kind, uploaded_by)
         values ($1, 'local', $3, 'image', 'png', 'image/png', 2048, repeat('0', 64), 'document', $2) returning id`,
        [orgId, landlordUserId, `basamanager/test/org/${orgId}/doc/stress`],
      );

      await db.query(
        `insert into documents (org_id, lease_id, kind, file_id, uploaded_by)
         values ($1, $2, 'nid_front', $3, $4)`,
        [orgId, leaseId, fileRow.id, landlordUserId],
      );
    });

    ctUser = { email: ctEmail, password: GOOD_PASSWORD };
    tUser = { email: tEmail, password: GOOD_PASSWORD };
  });

  const V13_SCENARIOS = [
    {
      name: 'landlord notices page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/notices${q}`);
        await page.locator('h1').waitFor();
        await page.locator('article.notice').first().waitFor();
      },
    },
    {
      name: 'caretaker notices page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, ctUser.email, ctUser.password, /\/c$/);
        await page.goto(`/c/notices${q}`);
        await page.locator('h1').waitFor();
        await page.locator('article.notice').first().waitFor();
      },
    },
    {
      name: 'tenant notices page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t/notices${q}`);
        await page.locator('h1').waitFor();
        await page.locator('article.notice').first().waitFor();
      },
    },
    {
      name: 'landlord lease documents tab with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/leases/${leaseId}${q}`);
        await page.locator('h1').waitFor();
        // Locale-independent: Documents is the 2nd tab (en-XA pseudo-localises the label).
        await page.getByRole('tab').nth(1).click();
        await page.locator('[data-testid^="document-row-"]').first().waitFor();
      },
    },
    {
      name: 'tenant lease page with documents and stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t/lease${q}`);
        await page.locator('h1').waitFor();
        await page.locator('[data-testid^="document-row-"]').first().waitFor();
      },
    },
    {
      name: 'landlord building detail notices tab with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/buildings/${bldId}${q}`);
        await page.locator('h1').waitFor();
        // Locale-independent: Notices is the 3rd tab (units, billing, notices, map).
        await page.getByRole('tab').nth(2).click();
        await page.locator('article.notice').first().waitFor();
      },
    },
  ];

  for (const scenario of V13_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: AUTH_WIDTHS[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of AUTH_WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});

test.describe('V14 Dashboards, Reports & Admin Layout Audit', () => {
  let llUser: { email: string; password: string };
  let ctUser: { email: string; password: string };
  let tUser: { email: string; password: string };
  let suspUser: { email: string; password: string };
  let adminUser: { email: string; password: string };

  test.beforeAll(async () => {
    llUser = await createVerifiedLandlord({ orgName: `${STRESS_BUILDING} Org` });
    const suspLandlord = await createVerifiedLandlord({ orgName: `${STRESS_BUILDING} Suspended` });
    suspUser = { email: suspLandlord.email, password: suspLandlord.password };
    adminUser = await createPlatformAdmin();

    const ctEmail = uniqueEmail('ct-v14-layout');
    const tEmail = uniqueEmail('t-v14-layout');
    const HASHED_PW =
      '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';
    const currentMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
    })
      .format(new Date())
      .slice(0, 7);

    await withOwnerDb(async (db) => {
      const {
        rows: [suspRow],
      } = await db.query(
        `select m.org_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [suspLandlord.email],
      );
      if (suspRow) {
        await db.query(`update organizations set status = 'suspended' where id = $1`, [suspRow['org_id']]);
      }

      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [llUser.email],
      );
      if (!orgRow) throw new Error('v14 layout org missing');
      const orgId = String(orgRow['org_id']);
      const llId = String(orgRow['user_id']);

      const {
        rows: [ct],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at) values ($1, $2, $3, now()) returning id`,
        [ctEmail, HASHED_PW, STRESS_NAMES[0]],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ct['id']],
      );
      const {
        rows: [t],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at) values ($1, $2, $3, now()) returning id`,
        [tEmail, HASHED_PW, STRESS_NAMES[1]],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, t['id']],
      );
      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, $2, 'Road 14', 'Dhanmondi', 'Dhaka', 900, 1, 10, 5) returning id`,
        [orgId, STRESS_BUILDING],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], bld['id']],
      );
      const {
        rows: [unit],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 2500000, 'submeter') returning id`,
        [orgId, bld['id']],
      );
      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 2500000, 5000000, 'active', $3) returning id`,
        [orgId, unit['id'], llId],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, lease['id'], tMem['id']],
      );
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, $3, '2025-01-10', 'partially_paid', 2500000, 1000000, now(), $4)`,
        [orgId, lease['id'], `${currentMonth}-01`, llId],
      );
      await db.query(
        `insert into payments (org_id, lease_id, amount_poisha, method, status, reference, paid_on, submitted_by)
         values ($1, $2, 500000, 'bkash', 'pending_claim', $3, current_date, $4)`,
        // Unique per beforeAll run (payments_one_claim_per_reference); still one long unbroken token.
        [
          orgId,
          lease['id'],
          `${STRESS_IDS.unbroken40Char}${randomUUID().replace(/-/g, '').slice(0, 8)}`,
          t['id'],
        ],
      );
      await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to)
         values ($1, $2, $3, $4, $5, 'plumbing', 'urgent', $6, 'Urgent issue', 'assigned', $7)`,
        [orgId, bld['id'], unit['id'], lease['id'], t['id'], `${STRESS_BUILDING} leak`, ctMem['id']],
      );
    });

    ctUser = { email: ctEmail, password: GOOD_PASSWORD };
    tUser = { email: tEmail, password: GOOD_PASSWORD };
  });

  const V14_SCENARIOS = [
    {
      name: 'landlord populated dashboard with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l${q}`);
        await page.getByTestId('kpi-billed').waitFor();
      },
    },
    {
      name: 'landlord reports page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, llUser.email, llUser.password);
        await page.goto(`/l/reports${q}`);
        await page.getByTestId('generate-building-statement').waitFor();
      },
    },
    {
      name: 'caretaker today dashboard with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, ctUser.email, ctUser.password, /\/c$/);
        await page.goto(`/c${q}`);
        await page.getByTestId('claims-count').waitFor();
      },
    },
    {
      name: 'tenant home due card with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, tUser.email, tUser.password, /\/t$/);
        await page.goto(`/t${q}`);
        await page.getByTestId('tenant-due-card').waitFor();
      },
    },
    {
      name: 'admin organisations page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, adminUser.email, adminUser.password, /\/a$/);
        await page.goto(`/a${q}`);
        await page.getByTestId('admin-org-search').waitFor();
      },
    },
    {
      name: 'admin health page with stress content',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, adminUser.email, adminUser.password, /\/a$/);
        await page.goto(`/a/health${q}`);
        await page.getByTestId('health-counts').waitFor();
      },
    },
    {
      name: 'suspended organisation page',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, suspUser.email, suspUser.password);
        await page.goto(`/l${q}`);
        await page.locator('h1').waitFor();
      },
    },
  ];

  const V14_WIDTHS = [320, 360, 390, 414, 768, 1440];
  for (const scenario of V14_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: V14_WIDTHS[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of V14_WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});

test.describe('V15 Move-out & account deletion layout (stress states)', () => {
  const V15_WIDTHS = [320, 360, 390, 414, 768, 1440];
  let world: Awaited<ReturnType<typeof createLeaseWorld>>;
  let noticeWorld: Awaited<ReturnType<typeof createLeaseWorld>>;

  test.beforeAll(async () => {
    world = await createLeaseWorld({
      tenantName: STRESS_NAMES[0],
      buildingName: STRESS_BUILDING,
      depositPoisha: 12500000,
      unpaidBills: [['2026-01-01', 200000]],
    });
    noticeWorld = await createLeaseWorld({ tenantName: STRESS_NAMES[2], buildingName: STRESS_BUILDING });
    // The tenant of this lease has already given notice, so the banner state is audited too.
    await withOwnerDb(async (db) => {
      await db.query(
        `update leases set status = 'notice', notice_date = '2026-12-01', end_date = '2027-02-15' where id = $1`,
        [noticeWorld.leaseId],
      );
    });
  });

  const V15_SCENARIOS = [
    {
      name: 'landlord lease detail with action buttons',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, world.landlord.email, world.landlord.password);
        await page.goto(`/l/leases/${world.leaseId}${q}`);
        await page.getByTestId('end-lease-btn').waitFor();
      },
    },
    {
      name: 'give notice dialog with a validation error',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, world.landlord.email, world.landlord.password);
        await page.goto(`/l/leases/${world.leaseId}${q}`);
        await page.getByTestId('give-notice-btn').click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('input[type="date"]').fill('2020-01-01');
        await dialog.locator('button[type="submit"]').click();
        await dialog.getByRole('alert').waitFor();
      },
    },
    {
      name: 'end lease dialog with the settlement preview',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, world.landlord.email, world.landlord.password);
        await page.goto(`/l/leases/${world.leaseId}${q}`);
        await page.getByTestId('end-lease-btn').click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('input[type="date"]').fill('2026-02-15');
        await dialog.getByTestId('settlement-breakdown').waitFor();
      },
    },
    {
      name: 'tenant lease page with notice banner',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, noticeWorld.tenantEmail, GOOD_PASSWORD, /\/t$/);
        await page.goto(`/t/lease${q}`);
        await page.getByTestId('notice-given-banner').waitFor();
      },
    },
    {
      name: 'tenant give notice dialog',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, world.tenantEmail, GOOD_PASSWORD, /\/t$/);
        await page.goto(`/t/lease${q}`);
        await page.getByTestId('give-notice-btn').click();
        await page.getByRole('dialog').waitFor();
      },
    },
    {
      name: 'delete account dialog with an error',
      setup: async (page: Page, q: string) => {
        await uiLogin(page, world.tenantEmail, GOOD_PASSWORD, /\/t$/);
        await page.goto(`/account${q}`);
        await page.locator('#delete button').first().click();
        const dialog = page.getByRole('dialog');
        await dialog.locator('#delete-confirm-text').fill('DELETE');
        await dialog.locator('#delete-confirm-password').fill('Totally-Wrong-Password-1');
        await dialog.locator('button.bg-danger, button:has-text("Delete")').last().click();
        await dialog.getByRole('alert').waitFor();
      },
    },
    {
      name: 'landing page after account deletion',
      setup: async (page: Page, q: string) => {
        const sep = q ? '&' : '?';
        await page.goto(`/${q}${sep}accountDeleted=1`);
        await page.getByTestId('account-deleted-message').waitFor();
      },
    },
  ];

  for (const scenario of V15_SCENARIOS) {
    for (const colorScheme of COLOR_SCHEMES) {
      for (const lng of LOCALES) {
        test(`${scenario.name} ${colorScheme} lng=${lng}`, async ({ page }) => {
          test.setTimeout(90_000);
          await clearRateLimits();
          await page.emulateMedia({ colorScheme });
          await page.setViewportSize({ width: V15_WIDTHS[0]!, height: 844 });
          await scenario.setup(page, lng === 'en-XA' ? '?lng=en-XA' : '');

          for (const width of V15_WIDTHS) {
            await page.setViewportSize({ width, height: 844 });
            await page.evaluate(() => document.fonts.ready); // measure with the final fonts, not the fallback
            const violations = await auditLayout(page);
            if (violations.length > 0) {
              console.error(
                `Layout violations in "${scenario.name}" (${width}px, ${colorScheme}, ${lng}):`,
                JSON.stringify(violations, null, 2),
              );
            }
            expect(violations, `${scenario.name} at ${width}px`).toEqual([]);
          }
        });
      }
    }
  }
});
