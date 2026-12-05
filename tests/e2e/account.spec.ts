import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { GOOD_PASSWORD, clearRateLimits, uiLogin, uiSignOut } from '../helpers/e2e-auth';
import { createLeaseWorld } from '../helpers/e2e-lease';

const VALID_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.beforeEach(async () => {
  await clearRateLimits();
});

test.describe('Account deletion (V15)', () => {
  test('a landlord cannot delete the account and is told why', async ({ page }) => {
    const world = await createLeaseWorld();
    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto('/account');
    await page.getByRole('button', { name: 'Delete my account…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('To confirm, please type DELETE below:').fill('DELETE');
    await dialog.getByLabel('Enter your password:').fill(world.landlord.password);
    await dialog.getByRole('button', { name: 'Delete account', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('hand over or close your organisations');
  });

  test('tenant deletes the account: wrong password stays inline; payments stay as "Former user #…", NID files are gone', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const paymentRef = `CASH-${randomUUID().slice(0, 8)}`;
    const world = await createLeaseWorld({
      tenantName: 'Selim Tenant',
      depositPoisha: 100000,
      confirmedPaymentRef: paymentRef,
    });

    // The landlord attaches the tenant's NID through the Documents tab; the file URL works for now.
    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await page.getByRole('tab', { name: /Documents/i }).click();
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    const uploadDialog = page.getByRole('dialog');
    await uploadDialog.getByLabel('Document type', { exact: true }).selectOption('nid_front');
    await uploadDialog.getByLabel('File', { exact: true }).setInputFiles({
      name: 'nid-front.png',
      mimeType: 'image/png',
      buffer: VALID_PNG_BUFFER,
    });
    const attachPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/leases/${world.leaseId}/documents`) && res.request().method() === 'POST',
    );
    await uploadDialog.getByRole('button', { name: 'Upload document', exact: true }).click();
    const attachRes = await attachPromise;
    expect(attachRes.status()).toBe(201);
    const { fileId } = ((await attachRes.json()) as { data: { fileId: string } }).data;
    const fileUrl = `/api/files/${fileId}/url`;
    const orgHeaders = { 'X-Org-Id': world.orgId };
    expect((await page.request.get(fileUrl, { headers: orgHeaders })).status()).toBe(200);
    await uiSignOut(page);

    // The tenant deletes the account from /account.
    await uiLogin(page, world.tenantEmail, GOOD_PASSWORD, /\/t$/);
    await page.goto('/account');
    await page.getByRole('button', { name: 'Delete my account…' }).click();
    const dialog = page.getByRole('dialog');
    const confirmBtn = dialog.getByRole('button', { name: 'Delete account', exact: true });
    await dialog.getByLabel('To confirm, please type DELETE below:').fill('DELETE');
    await dialog.getByLabel('Enter your password:').fill('Totally-Wrong-Password-1');
    await confirmBtn.click();
    await expect(dialog.getByRole('alert')).toContainText('That password is incorrect.');
    await dialog.getByLabel('Enter your password:').fill(GOOD_PASSWORD);
    await confirmBtn.click();

    await expect(page).toHaveURL(/\/\?accountDeleted=1/);
    await expect(page.getByTestId('account-deleted-message')).toContainText('Your account has been deleted');

    // The landlord still sees the tenant's lease and payment, now anonymised; the NID file is gone.
    await uiLogin(page, world.landlord.email, world.landlord.password);
    await page.goto(`/l/leases/${world.leaseId}`);
    await expect(page.getByText(/Former user #[0-9a-f]{8}/).first()).toBeVisible();
    await expect(page.getByText('Selim Tenant')).toHaveCount(0);
    await page.goto('/l/payments');
    await page.getByRole('tab', { name: /Payment History/i }).click();
    await expect(page.getByText(paymentRef).first()).toBeVisible();
    expect((await page.request.get(fileUrl, { headers: orgHeaders })).status()).toBe(404);
  });
});
