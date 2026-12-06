import { test, expect } from '@playwright/test';
import { GOOD_PASSWORD, clearRateLimits, uiLogin, uiSignOut } from '../helpers/e2e-auth';
import { createLeaseWorld, runPdfWorkerSync } from '../helpers/e2e-lease';

test.beforeEach(async () => {
  await clearRateLimits();
});

function dhakaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
}

/** The banner shows the date the way the app formats dates ('26 Dec 2026', Asia/Dhaka). */
function shownDate(isoDate: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(isoDate));
}

function plusDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

test.describe('Move-out: notice, settlement and end lease (V15)', () => {
  test('landlord ends a lease: settlement equals the hand-computed Rule 7 example, PDF downloads', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    // Rule 7 / Example 7 (07-BILLING), computed by hand:
    //   monthly rent ৳10,000; move out on 15 Feb 2026 (February 2026 has 28 days, the 15th is the last day lived)
    //   (a past month on purpose: the move-out month may not be later than the current Dhaka month)
    //   final bill   = roundTaka(10,000 x 15 / 28) = roundTaka(5,357.14) = ৳5,357
    //   unpaid Jan 2026 bill                                             = ৳2,000
    //   total dues   = 5,357 + 2,000                                     = ৳7,357
    //   deposit held                                                      = ৳24,000, credit ৳0
    //   settlement   = 24,000 - 7,357 + 0                                = ৳16,643 refund to the tenant
    const world = await createLeaseWorld({
      depositPoisha: 2400000,
      monthlyRentPoisha: 1000000,
      unpaidBills: [['2026-01-01', 200000]],
    });

    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await expect(page.getByTestId('give-notice-btn')).toBeVisible();
    await page.getByTestId('end-lease-btn').click();

    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Move-out date').fill('2026-02-15');

    await expect(dialog.getByTestId('settlement-final-total')).toHaveText('৳5,357');
    await expect(dialog.getByTestId('settlement-total-dues')).toHaveText('৳7,357');
    await expect(dialog.getByTestId('settlement-deposit')).toHaveText('৳24,000');
    await expect(dialog.getByTestId('settlement-credit')).toHaveText('৳0');
    await expect(dialog.getByTestId('settlement-outcome-amount')).toHaveText('৳16,643');
    await expect(dialog.getByText('Refund to tenant')).toBeVisible();

    await dialog.getByTestId('end-lease-confirm').click();
    await expect(dialog.getByTestId('end-result-status')).toHaveText('Ended');
    await expect(dialog.getByTestId('settlement-outcome-amount')).toHaveText('৳16,643');
    await expect(dialog.getByTestId('settlement-pdf-rendering')).toBeVisible();

    runPdfWorkerSync();

    const link = dialog.getByTestId('settlement-pdf-download');
    await expect(link).toBeVisible({ timeout: 15_000 });
    const downloadPromise = page.waitForEvent('download');
    await link.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename().length).toBeGreaterThan(0);

    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByText('Ended', { exact: true }).first()).toBeVisible();
    // An ended lease offers neither action; the saved settlement PDF stays reachable.
    await expect(page.getByTestId('end-lease-btn')).toHaveCount(0);
    await expect(page.getByTestId('give-notice-btn')).toHaveCount(0);
    await expect(page.getByTestId('settlement-card')).toBeVisible();
  });

  test('dues larger than the deposit: tenant owes and the lease ends with dues', async ({ page }) => {
    // Deposit ৳5,000; unpaid Jan ৳12,000; final bill for 15 Feb 2026 = ৳5,357 -> 5,000 - 17,357 = -12,357 owed.
    const world = await createLeaseWorld({
      depositPoisha: 500000,
      monthlyRentPoisha: 1000000,
      unpaidBills: [['2026-01-01', 1200000]],
    });
    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await page.getByTestId('end-lease-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Move-out date').fill('2026-02-15');
    await expect(dialog.getByTestId('settlement-outcome-amount')).toHaveText('৳12,357');
    await expect(dialog.getByText('Tenant still owes')).toBeVisible();
    await dialog.getByTestId('end-lease-confirm').click();
    await expect(dialog.getByTestId('end-result-status')).toHaveText('Ended with dues');
  });

  test('a date before the lease started is refused inline and nothing is ended', async ({ page }) => {
    const world = await createLeaseWorld({ depositPoisha: 100000 });
    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await page.getByTestId('end-lease-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Move-out date').fill('2025-12-01');
    await expect(dialog.getByRole('alert')).toContainText(/start date/i);
    await expect(dialog.getByTestId('end-lease-confirm')).toBeDisabled();
  });

  test('tenant gives notice from /t/lease, the landlord sees the lease on notice and can still end it', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const world = await createLeaseWorld({ depositPoisha: 100000 });
    const moveOut = plusDays(dhakaToday(), 20);

    await uiLogin(page, world.tenantEmail, GOOD_PASSWORD, /\/t$/);
    await page.goto('/t/lease');
    await page.getByTestId('give-notice-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Move-out date').fill(moveOut);
    await dialog.getByRole('button', { name: 'Give notice', exact: true }).click();
    await expect(page.getByTestId('notice-given-banner')).toContainText(shownDate(moveOut));
    await expect(page.getByTestId('give-notice-btn')).toHaveCount(0);
    await uiSignOut(page);

    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await expect(page.getByText('Notice given', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('give-notice-btn')).toHaveCount(0);
    await page.getByTestId('end-lease-btn').click();
    await expect(page.getByRole('dialog').getByLabel('Move-out date')).toHaveValue(moveOut);
  });

  test('landlord gives notice with a date picker and a past date is refused', async ({ page }) => {
    const world = await createLeaseWorld();
    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await page.getByTestId('give-notice-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Move-out date').fill(plusDays(dhakaToday(), -3));
    await dialog.getByRole('button', { name: 'Give notice', exact: true }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.getByLabel('Move-out date').fill(plusDays(dhakaToday(), 10));
    await dialog.getByRole('button', { name: 'Give notice', exact: true }).click();
    await expect(page.getByText('Notice given', { exact: true }).first()).toBeVisible();
  });
});
