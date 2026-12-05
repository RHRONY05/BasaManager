import { test, expect } from '@playwright/test';
import {
  GOOD_PASSWORD,
  clearRateLimits,
  createVerifiedLandlord,
  uiLogin,
  uniqueEmail,
  withOwnerDb,
} from '../helpers/e2e-auth';

const HASHED_PW =
  '$argon2id$v=19$m=65536,t=3,p=4$5NMHEWU/m9aFURYAdOKkag$dBbNwB8LsAt7SUHN8js2R92kmJlYU9/Zr+ffCXnXypY';

// Valid 1x1 PNG pixel for upload tests
const VALID_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test.beforeEach(async () => {
  await clearRateLimits();
});

test.describe('Lease Documents (V13)', () => {
  test('landlord uploads NID -> tenant views -> caretaker has no Documents tab & 404 on file URL -> landlord deletes -> URL 404', async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);

    const landlord = await createVerifiedLandlord();
    const caretakerEmail = uniqueEmail('caretaker-doc');
    const tenantEmail = uniqueEmail('tenant-doc');

    let orgId = '';
    let landlordUserId = '';
    let buildingId = '';
    let leaseId = '';

    await withOwnerDb(async (db) => {
      const {
        rows: [orgRow],
      } = await db.query(
        `select m.org_id, m.user_id from users u join memberships m on m.user_id = u.id where u.email = $1`,
        [landlord.email],
      );
      if (!orgRow) throw new Error('Landlord org not found');
      orgId = String(orgRow['org_id']);
      landlordUserId = String(orgRow['user_id']);

      const {
        rows: [ctUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Jamal Caretaker', now()) returning id`,
        [caretakerEmail, HASHED_PW],
      );
      const {
        rows: [ctMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'caretaker', 'active') returning id`,
        [orgId, ctUser['id']],
      );

      const {
        rows: [tUser],
      } = await db.query(
        `insert into users (email, password_hash, full_name, email_verified_at)
         values ($1, $2, 'Nusrat Tenant', now()) returning id`,
        [tenantEmail, HASHED_PW],
      );
      const {
        rows: [tMem],
      } = await db.query(
        `insert into memberships (org_id, user_id, role, status) values ($1, $2, 'tenant', 'active') returning id`,
        [orgId, tUser['id']],
      );

      const {
        rows: [bld],
      } = await db.query(
        `insert into buildings (org_id, name, address, area, city, electricity_rate_poisha, bill_day, due_day, grace_days)
         values ($1, 'Shanti Neer', 'House 12, Road 3', 'Nasirabad', 'Chattogram', 900, 1, 10, 2) returning id`,
        [orgId],
      );
      buildingId = String(bld['id']);

      await db.query(
        `insert into caretaker_buildings (org_id, membership_id, building_id) values ($1, $2, $3)`,
        [orgId, ctMem['id'], buildingId],
      );

      const {
        rows: [unit],
      } = await db.query(
        `insert into units (org_id, building_id, label, floor, type, default_rent_poisha, electricity_mode)
         values ($1, $2, '4A', 4, 'family_flat', 1800000, 'none') returning id`,
        [orgId, buildingId],
      );

      const {
        rows: [lease],
      } = await db.query(
        `insert into leases (org_id, unit_id, start_date, monthly_rent_poisha, deposit_poisha, status, created_by)
         values ($1, $2, '2026-10-01', 1800000, 3600000, 'active', $3) returning id`,
        [orgId, unit['id'], landlordUserId],
      );
      leaseId = String(lease['id']);

      await db.query(
        `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
        [orgId, leaseId, tMem['id']],
      );
    });

    // 1. Landlord logs in and uploads NID — front on /l/leases/:id Documents tab
    await uiLogin(page, landlord.email, landlord.password, /\/l$/);
    await page.goto(`/l/leases/${leaseId}`);

    const documentsTab = page.getByRole('tab', { name: /Documents/i });
    await expect(documentsTab).toBeVisible();
    await documentsTab.click();

    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    const uploadDialog = page.getByRole('dialog');
    await expect(uploadDialog).toBeVisible();
    await uploadDialog.getByLabel('Document type', { exact: true }).selectOption('nid_front');
    await uploadDialog.getByLabel('File', { exact: true }).setInputFiles({
      name: 'nid-front.png',
      mimeType: 'image/png',
      buffer: VALID_PNG_BUFFER,
    });

    const attachPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/leases/${leaseId}/documents`) && res.request().method() === 'POST',
    );
    await uploadDialog.getByRole('button', { name: 'Upload document', exact: true }).click();
    const attachRes = await attachPromise;
    expect(attachRes.status()).toBe(201);
    const attachedBody = (await attachRes.json()) as { data: { id: string; fileId: string } };
    const documentId = attachedBody.data.id;
    const fileId = attachedBody.data.fileId;
    const fileUrlEndpoint = `/api/files/${fileId}/url`;

    const docRow = page.getByTestId(`document-row-${documentId}`);
    await expect(docRow).toBeVisible();
    await expect(docRow.getByText('NID — front', { exact: true })).toBeVisible();

    // Landlord views document and captures signed URL
    const signedResPromise = page.waitForResponse(
      (res) => res.url().includes(fileUrlEndpoint) && res.request().method() === 'GET',
    );
    await page.getByTestId(`document-view-${documentId}`).click();
    const signedRes = await signedResPromise;
    expect(signedRes.status()).toBe(200);
    const signedBody = (await signedRes.json()) as { data: { url: string } };
    const signedUrl = signedBody.data.url;

    const previewDialog = page.getByRole('dialog');
    await expect(previewDialog.getByRole('img', { name: 'NID — front', exact: true })).toBeVisible();
    await previewDialog.getByRole('button', { name: 'Close', exact: true }).click();

    // 2. Tenant views the uploaded NID on /t/lease and has no Delete button
    const tenantContext = await browser.newContext();
    const tenantPage = await tenantContext.newPage();
    try {
      await uiLogin(tenantPage, tenantEmail, GOOD_PASSWORD, /\/t$/);
      await tenantPage.goto('/t/lease');
      const tenantDocRow = tenantPage.getByTestId(`document-row-${documentId}`);
      await expect(tenantDocRow).toBeVisible();
      await expect(tenantDocRow.getByText('NID — front', { exact: true })).toBeVisible();
      await expect(tenantPage.getByTestId(`document-delete-${documentId}`)).toHaveCount(0);

      await tenantPage.getByTestId(`document-view-${documentId}`).click();
      const tenantPreview = tenantPage.getByRole('dialog');
      const previewImg = tenantPreview.getByRole('img', { name: 'NID — front', exact: true });
      await expect(previewImg).toBeVisible();
      const imgLoaded = await previewImg.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      );
      expect(imgLoaded).toBe(true);
      await tenantPreview.getByRole('button', { name: 'Close', exact: true }).click();
    } finally {
      await tenantContext.close();
    }

    // 3. Caretaker has NO Documents tab and receives 404 on document file URL copied from landlord
    const caretakerContext = await browser.newContext();
    const caretakerPage = await caretakerContext.newPage();
    try {
      await uiLogin(caretakerPage, caretakerEmail, GOOD_PASSWORD, /\/c$/);
      await expect(caretakerPage.getByRole('tab', { name: /Documents/i })).toHaveCount(0);
      await expect(caretakerPage.getByRole('link', { name: /Documents/i })).toHaveCount(0);

      const meRes = await caretakerPage.request.get('/api/me');
      const meJson = (await meRes.json()) as { data: { memberships: Array<{ orgId: string }> } };
      const ctOrgId = meJson.data.memberships[0]!.orgId;

      const fileUrlRes = await caretakerPage.request.get(fileUrlEndpoint, {
        headers: { 'X-Org-Id': ctOrgId },
      });
      expect(fileUrlRes.status()).toBe(404);

      const leaseDocsRes = await caretakerPage.request.get(`/api/leases/${leaseId}/documents`, {
        headers: { 'X-Org-Id': ctOrgId },
      });
      expect(leaseDocsRes.status()).toBe(404);
    } finally {
      await caretakerContext.close();
    }

    // 4. Landlord deletes NID -> URL no longer works (404)
    await page.getByTestId(`document-delete-${documentId}`).click();
    const deleteDialog = page.getByRole('dialog');
    await expect(
      deleteDialog.getByRole('heading', { name: 'Delete NID — front?', exact: true }),
    ).toBeVisible();
    await deleteDialog.getByRole('button', { name: 'Delete document', exact: true }).click();

    await expect(docRow).toHaveCount(0);

    const meRes = await page.request.get('/api/me');
    const meJson = (await meRes.json()) as { data: { memberships: Array<{ orgId: string }> } };
    const llOrgId = meJson.data.memberships[0]!.orgId;

    const afterDeleteUrlRes = await page.request.get(fileUrlEndpoint, {
      headers: { 'X-Org-Id': llOrgId },
    });
    expect(afterDeleteUrlRes.status()).toBe(404);

    const afterDeleteSignedRes = await page.request.get(signedUrl);
    expect(afterDeleteSignedRes.status()).toBe(404);
  });
});
