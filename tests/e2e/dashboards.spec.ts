import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import {
  clearRateLimits,
  createVerifiedLandlord,
  GOOD_PASSWORD,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

function currentDhakaMonth(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .slice(0, 7);
}

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

test.describe('Dashboards (V14)', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('landlord KPIs, 6-month chart, month switch, caretaker metrics, tenant due/all-paid, and suspended org', async ({
    page,
  }) => {
    const landlord = await createVerifiedLandlord({ orgName: 'Padma Properties' });
    const caretakerEmail = uniqueEmail('caretaker-dash');
    const tenantDueEmail = uniqueEmail('tenant-due-dash');
    const tenantPaidEmail = uniqueEmail('tenant-paid-dash');

    // payments_one_claim_per_reference: desktop and mobile share one DB, so make it unique.
    const claimRef = `BKASH-E2E-${randomUUID().slice(0, 8)}`;
    const thisMonth = currentDhakaMonth();
    const prevMonth = shiftMonth(thisMonth, -1);

    /*
     * Hand-computed expected values for current month (thisMonth):
     * - Building: 2 units (4A rented to Tenant Due, 4B vacant; plus Paid org unit in separate test flow -> Wait:
     *   Keep 2 units in landlord org: 4A active submeter occupied, 4B vacant).
     *   Occupancy = 1 / 2 = 50% ("1 of 2 occupied").
     * - Current month bills in Padma Properties:
     *   - Bill A (4A): issued/partially_paid, overdue (due_date 2025-01-10), total = 1,500,000 poisha (৳15,000),
     *     paid = 500,000 poisha (৳5,000) -> balance = 1,000,000 poisha (৳10,000).
     *   - Bill Draft (4A): draft (excluded from KPI billed/collected/outstanding!), total = 1,200,000 poisha (৳12,000).
     * - Previous month bill (prevMonth):
     *   - Bill Prev (4A): paid, total = 1,500,000 poisha (৳15,000), paid = 1,500,000 poisha (৳15,000).
     *
     * Therefore for current month:
     * - Billed KPI:      ৳15,000
     * - Collected KPI:   ৳5,000  (33% of billed)
     * - Outstanding KPI: ৳10,000 (1 overdue bill across all open bills)
     * - Occupancy KPI:   50%     (1 of 2 occupied)
     * - Needs you:       1 draft bill waiting, 1 payment claim waiting (৳3,000 bKash), 1 open request (1 urgent)
     *
     * When switching to prevMonth:
     * - Billed KPI:      ৳15,000
     * - Collected KPI:   ৳15,000 (100% of billed)
     *
     * Caretaker (/c):
     * - readingsMissing: 1 (Unit 4A submeter with no reading in thisMonth)
     * - pendingClaims:   1
     * - myRequests:      1 assigned urgent request
     *
     * Tenant Due (/t):
     * - dues total:      ৳10,000, Overdue badge visible, Pay now + I paid another way visible
     */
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

      // Caretaker user + membership
      const {
        rows: [ctUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Karim Caretaker', now()) returning id`,
        [caretakerEmail, HASHED_PW],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ctUser['id']],
      );

      // Tenant user + membership
      const {
        rows: [tUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Nusrat Tenant', now()) returning id`,
        [tenantDueEmail, HASHED_PW],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tUser['id']],
      );

      // Building + Caretaker assignment
      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Padma Tower', 'Road 12, Banani', 'Banani', 'Dhaka', 900, 1, 10, 5) returning id`,
        [orgId],
      );
      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], bld['id']],
      );

      // Units: 4A (submeter, rented) & 4B (vacant)
      const {
        rows: [unit4A],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1500000, 'submeter') returning id`,
        [orgId, bld['id']],
      );
      const {
        rows: [unit4B],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4B', 4, 'family_flat', 1200000, 'none') returning id`,
        [orgId, bld['id']],
      );

      // Active Lease on 4A
      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2025-01-01', 1500000, 0, 'active', $3) returning id`,
        [orgId, unit4A['id'], landlordUserId],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, lease['id'], tMem['id']],
      );

      // Bills:
      // 1) Current month partially_paid (overdue)
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, $3, '2025-01-10', 'partially_paid', 1500000, 500000, now(), $4)`,
        [orgId, lease['id'], `${thisMonth}-01`, landlordUserId],
      );
      // 2) Current month draft (should appear in Needs you, NOT in billed KPI).
      // bills is unique per (org, lease, period_month), so the draft lives on a
      // second lease: an ended one on the vacant unit 4B (occupancy stays 1 of 2).
      const {
        rows: [endedLease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, end_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2024-01-01', '2024-12-31', 1200000, 0, 'ended', $3) returning id`,
        [orgId, unit4B['id'], landlordUserId],
      );
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha)
         values ($1, $2, $3, $4, 'draft', 1200000, 0)`,
        [orgId, endedLease['id'], `${thisMonth}-01`, `${thisMonth}-10`],
      );
      // 3) Previous month paid bill
      await db.query(
        `insert into bills (org_id, lease_id, period_month, due_date, status, total_poisha, paid_poisha, issued_at, issued_by)
         values ($1, $2, $3, $4, 'paid', 1500000, 1500000, now(), $5)`,
        [orgId, lease['id'], `${prevMonth}-01`, `${prevMonth}-10`, landlordUserId],
      );

      // Pending payment claim (৳3,000 bKash)
      await db.query(
        `insert into payments (org_id, lease_id, amount_poisha, method, status, reference, paid_on, submitted_by)
         values ($1, $2, 300000, 'bkash', 'pending_claim', $4, current_date, $3)`,
        [orgId, lease['id'], tUser['id'], claimRef],
      );

      // Assigned urgent maintenance request
      await db.query(
        `insert into maintenance_requests (org_id, building_id, unit_id, lease_id, created_by, category, priority, title, description, status, assigned_to)
         values ($1, $2, $3, $4, $5, 'gas', 'urgent', 'Kitchen gas smell', 'Urgent repair needed', 'assigned', $6)`,
        [orgId, bld['id'], unit4A['id'], lease['id'], tUser['id'], ctMem['id']],
      );

      // Building notice for tenant home
      await db.query(
        `insert into notices (org_id, building_id, title, body, pinned, created_by)
         values ($1, $2, 'Generator check Saturday', 'Maintenance from 10 AM to 11 AM.', true, $3)`,
        [orgId, bld['id'], landlordUserId],
      );

      // Separate org with All Paid tenant + Suspended org user test later
      const {
        rows: [paidOrg],
      } = await db.query(
        `insert into organizations (name, slug, status, created_by) values ('Zero Dues Org', $1, 'active', $2) returning id`,
        [`zero-dues-${randomUUID()}`, landlordUserId],
      );
      const {
        rows: [paidTenant],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Paid Tenant', now()) returning id`,
        [tenantPaidEmail, HASHED_PW],
      );
      const {
        rows: [paidMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [paidOrg['id'], paidTenant['id']],
      );
      const {
        rows: [paidBld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Green Villa', 'Road 3', 'Uttara', 'Dhaka', 900, 1, 10, 5) returning id`,
        [paidOrg['id']],
      );
      const {
        rows: [paidUnit],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '1A', 1, 'family_flat', 1000000, 'none') returning id`,
        [paidOrg['id'], paidBld['id']],
      );
      const {
        rows: [paidLease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-01-01', 1000000, 0, 'active', $3) returning id`,
        [paidOrg['id'], paidUnit['id'], paidTenant['id']],
      );
      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [paidOrg['id'], paidLease['id'], paidMem['id']],
      );
    });

    // 1. Landlord dashboard KPIs, Needs you, chart toggle, month switch
    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await expect(page.getByTestId('kpi-billed')).toContainText('৳15,000');
    await expect(page.getByTestId('kpi-collected')).toContainText('৳5,000');
    await expect(page.getByTestId('kpi-collected')).toContainText('33% of billed');
    await expect(page.getByTestId('kpi-outstanding')).toContainText('৳10,000');
    await expect(page.getByTestId('kpi-outstanding')).toContainText('1 overdue bill');
    await expect(page.getByTestId('kpi-occupancy')).toContainText('50%');
    await expect(page.getByTestId('kpi-occupancy')).toContainText('1 of 2 occupied');

    await expect(page.getByTestId('needs-drafts')).toContainText('1 draft bill waiting');
    await expect(page.getByTestId('needs-claims')).toContainText('1 payment claim waiting');
    await expect(page.getByTestId('needs-requests')).toContainText('1 open request');
    await expect(page.getByText(claimRef)).toBeVisible();
    await expect(page.getByText('Kitchen gas smell')).toBeVisible();

    // Accessible table toggle
    await page.getByTestId('collection-chart-toggle').click();
    await expect(page.getByRole('table', { name: /billed vs collected/i })).toBeVisible();
    await page.getByTestId('collection-chart-toggle').click();
    await expect(page.getByRole('table', { name: /billed vs collected/i })).not.toBeVisible();

    // Switch to previous month -> ৳15,000 collected (100%)
    await page.getByTestId('month-prev').click();
    await expect(page.getByTestId('kpi-collected')).toContainText('৳15,000');
    await expect(page.getByTestId('kpi-collected')).toContainText('100% of billed');

    // 2. Caretaker /c
    await page.getByTestId('account-menu-button').filter({ visible: true }).first().click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await uiLogin(page, caretakerEmail, GOOD_PASSWORD, /\/c$/);
    await expect(page.getByTestId('claims-count')).toHaveText('1');
    await expect(page.getByTestId('readings-count')).toHaveText('1');
    await expect(page.getByText('Kitchen gas smell')).toBeVisible();

    // 3. Tenant with overdue bill (/t)
    await page.getByTestId('account-menu-button').filter({ visible: true }).first().click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await uiLogin(page, tenantDueEmail, GOOD_PASSWORD, /\/t$/);
    await expect(page.getByTestId('tenant-due-total')).toHaveText('৳10,000');
    await expect(page.getByTestId('tenant-overdue-badge')).toBeVisible();
    await expect(page.getByTestId('tenant-pay-now')).toBeVisible();
    await expect(page.getByTestId('tenant-paid-another-way')).toBeVisible();
    await expect(page.getByTestId('tenant-home-notice')).toContainText('Generator check Saturday');

    // 4. Tenant with zero dues (/t All paid)
    await page.getByTestId('account-menu-button').filter({ visible: true }).first().click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await uiLogin(page, tenantPaidEmail, GOOD_PASSWORD, /\/t$/);
    await expect(page.getByTestId('tenant-due-card')).toContainText('All Paid');
    await expect(page.getByTestId('tenant-pay-now')).not.toBeVisible();

    // 5. Suspended organisation shows full-page suspended state
    await withOwnerDb(async (db) => {
      await db.query(`update organizations set status = 'suspended' where id = $1`, [orgId]);
    });
    await page.getByTestId('account-menu-button').filter({ visible: true }).first().click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await expect(page.getByRole('heading', { name: /This account is suspended/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sign out/i })).toBeVisible();
    await expect(page.getByTestId('kpi-billed')).not.toBeVisible();
  });
});
