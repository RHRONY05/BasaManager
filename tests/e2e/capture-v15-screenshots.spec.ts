import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { GOOD_PASSWORD, clearRateLimits, uiLogin } from '../helpers/e2e-auth';
import { createLeaseWorld, runPdfWorkerSync } from '../helpers/e2e-lease';

test.describe('V15 Visual Evidence Capture @capture', () => {
  test.beforeEach(async () => {
    await clearRateLimits();
  });

  test('captures move-out, the settlement and account deletion at 1440 and 390', async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);

    // Same numbers as the move-out e2e: deposit ৳24,000, unpaid Jan ৳2,000, move out 15 Feb 2027 -> refund ৳16,643.
    const endWorld = await createLeaseWorld({
      tenantName: 'Rahim Uddin',
      buildingName: 'Shanti Neer',
      depositPoisha: 2400000,
      monthlyRentPoisha: 1000000,
      unpaidBills: [['2027-01-01', 200000]],
    });
    const tenantWorld = await createLeaseWorld({
      tenantName: 'Nusrat Jahan',
      buildingName: 'Shanti Neer',
      depositPoisha: 2400000,
    });

    const outDir = path.resolve(process.cwd(), 'docs/public/screenshots/move-out');
    fs.mkdirSync(outDir, { recursive: true });

    const snap = async (p: Page, name: string, before?: () => Promise<void>) => {
      for (const v of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        await p.setViewportSize(v);
        await p.emulateMedia({ colorScheme: 'light' });
        await before?.();
        await p.waitForTimeout(300);
        await p.screenshot({ path: path.join(outDir, `${name}-${v.width}.png`), fullPage: false });
      }
    };

    // Landlord: lease detail, the End lease dialog with the settlement, the ended lease with its PDF
    await uiLogin(page, endWorld.landlord.email, endWorld.landlord.password);
    await page.goto(`/l/leases/${endWorld.leaseId}`);
    await expect(page.getByTestId('give-notice-btn')).toBeVisible();
    await expect(page.getByTestId('end-lease-btn')).toBeVisible();
    await snap(page, 'lease-detail-actions');

    await page.getByTestId('end-lease-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Move-out date').fill('2027-02-15');
    await expect(dialog.getByTestId('settlement-outcome-amount')).toHaveText('৳16,643');
    await expect(dialog.getByText('Refund to tenant')).toBeVisible();
    await snap(page, 'end-lease-settlement');

    await dialog.getByTestId('end-lease-confirm').click();
    await expect(dialog.getByTestId('end-result-status')).toHaveText('Ended');
    runPdfWorkerSync();
    await expect(dialog.getByTestId('settlement-pdf-download')).toBeVisible({ timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByTestId('end-lease-btn')).toHaveCount(0);
    await expect(page.getByTestId('settlement-card')).toBeVisible();
    await expect(page.getByTestId('settlement-pdf-download')).toBeVisible({ timeout: 15_000 });
    await snap(page, 'lease-ended-settlement-pdf', () =>
      page.getByTestId('settlement-card').evaluate((el) => el.scrollIntoView({ block: 'center' })),
    );

    // Tenant: Give notice on /t/lease, then the delete-account section on /account
    const ctx = await browser.newContext();
    const tp = await ctx.newPage();
    try {
      await uiLogin(tp, tenantWorld.tenantEmail, GOOD_PASSWORD, /\/t$/);
      await tp.goto('/t/lease');
      await expect(tp.getByTestId('give-notice-btn')).toBeVisible();
      await snap(tp, 'tenant-lease-give-notice');

      await tp.goto('/account');
      const deleteBtn = tp.getByRole('button', { name: 'Delete my account…' });
      await expect(deleteBtn).toBeVisible();
      await snap(tp, 'account-delete-section', () =>
        deleteBtn.evaluate((el) => el.scrollIntoView({ block: 'center' })),
      );
    } finally {
      await ctx.close();
    }
  });
});
