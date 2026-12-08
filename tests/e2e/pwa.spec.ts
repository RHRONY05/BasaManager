import { test, expect } from '@playwright/test';

/**
 * Installable PWA (V16): a valid manifest, a service worker that registers and takes control, and the
 * "You're offline" banner. Desktop Chromium only: the mobile project runs the same browser engine and adds nothing here.
 */

interface ManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: string;
}

test.describe('PWA (V16)', () => {
  test.beforeEach(({ browserName }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop' || browserName !== 'chromium', 'desktop chromium only');
  });

  test('manifest is valid: name, start_url, standalone, theme colour, 192/512 and maskable icons', async ({
    page,
    request,
  }) => {
    await page.goto('/login');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    expect(href, 'the page links a manifest').toBeTruthy();

    const res = await request.get(new URL(href!, page.url()).toString());
    expect(res.status()).toBe(200);
    const manifest = (await res.json()) as {
      name?: string;
      short_name?: string;
      start_url?: string;
      scope?: string;
      display?: string;
      theme_color?: string;
      background_color?: string;
      icons?: ManifestIcon[];
    };

    expect(manifest.name).toBe('BasaManager');
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);

    const icons = manifest.icons ?? [];
    const anyIcons = icons.filter((i) => (i.purpose ?? 'any').split(' ').includes('any'));
    expect(anyIcons.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
    const maskable = icons.filter((i) => (i.purpose ?? '').split(' ').includes('maskable'));
    expect(maskable.length, 'a maskable icon').toBeGreaterThan(0);

    // Every icon is a real PNG of the size it declares.
    for (const icon of icons) {
      const iconRes = await request.get(new URL(icon.src, page.url()).toString());
      expect(iconRes.status(), icon.src).toBe(200);
      expect(iconRes.headers()['content-type'], icon.src).toContain('image/png');
      const png = await iconRes.body();
      const [w, h] = (icon.sizes ?? '').split('x').map(Number);
      expect(png.readUInt32BE(16), `${icon.src} width`).toBe(w);
      expect(png.readUInt32BE(20), `${icon.src} height`).toBe(h);
    }

    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', /^#[0-9a-f]{6}$/i);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  });

  test('service worker registers, activates and controls the page', async ({ page }) => {
    await page.goto('/login');
    const scope = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.scope;
    });
    expect(scope).toBe('http://localhost:4173/');

    // The worker claims clients on activate; a reload is controlled from the first byte.
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state ?? null))
      .toBe('activated');
    const scriptUrl = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL);
    expect(scriptUrl).toMatch(/\/sw\.js$/);
  });

  test('offline: the banner appears and goes away when the connection returns; the shell still opens', async ({
    page,
    context,
  }) => {
    await page.goto('/login');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // controlled by the worker from here on
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);

    await context.setOffline(true);
    const banner = page.getByTestId('offline-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/offline/i);
    await expect(banner).toHaveAttribute('role', 'status');

    // The app shell comes from the cache while offline.
    await page.reload();
    await expect(page.locator('h1').first()).toBeVisible();
    await expect(page.getByTestId('offline-banner')).toBeVisible();

    await context.setOffline(false);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
  });
});
