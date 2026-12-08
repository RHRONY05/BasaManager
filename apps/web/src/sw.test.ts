import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sanitizeSameOriginPath } from './sw';

describe('sw same-origin link validation', () => {
  const origin = 'https://basamanager.rhrony05.me';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('allows normal same-origin paths with query strings and hashes', () => {
    expect(sanitizeSameOriginPath('/notifications', origin)).toBe('/notifications');
    expect(sanitizeSameOriginPath('/t/bills/123?tab=all#details', origin)).toBe(
      '/t/bills/123?tab=all#details',
    );
  });

  it('rejects protocol-relative // links and backslash variants', () => {
    const dangerousLinks = [
      '//evil.example/phish',
      '///evil.example/phish',
      '/\\evil.example/phish',
      '\\/evil.example/phish',
      '\\\\evil.example\\share',
      '/path\\evil',
      'https://evil.example/phish',
      'javascript:alert(1)',
      ' /\\evil.example',
      '\t//evil.example',
      '/good\npath',
      '',
      null,
      123,
    ];

    for (const candidate of dangerousLinks) {
      expect(sanitizeSameOriginPath(candidate, origin)).toBe('/notifications');
    }
  });

  it('notificationclick handler ignores protocol-relative // and backslash links', async () => {
    const openWindow = vi.fn().mockResolvedValue(null);
    const matchAll = vi.fn().mockResolvedValue([]);
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();

    const listeners = new Map<string, (ev: unknown) => void>();
    const addSpy = vi
      .spyOn(self, 'addEventListener')
      .mockImplementation((type: string, cb: EventListenerOrEventListenerObject | null) => {
        if (typeof cb === 'function') {
          listeners.set(type, cb as (ev: unknown) => void);
        }
      });

    Object.defineProperty(self, 'clients', {
      configurable: true,
      value: { matchAll, openWindow, claim: vi.fn() },
    });
    Object.defineProperty(self, 'registration', {
      configurable: true,
      value: { showNotification },
    });

    vi.resetModules();
    await import('./sw');

    const pushHandler = listeners.get('push');
    const clickHandler = listeners.get('notificationclick');
    expect(pushHandler).toBeDefined();
    expect(clickHandler).toBeDefined();

    const pushPromises: Promise<unknown>[] = [];
    pushHandler!({
      data: {
        json: () => ({ title: 'Test', body: 'Hello', link: '//evil.example/steal' }),
        text: () => '',
      },
      waitUntil: (p: Promise<unknown>) => pushPromises.push(p),
    });
    await Promise.all(pushPromises);
    expect(showNotification).toHaveBeenCalledWith('Test', {
      body: 'Hello',
      tag: undefined,
      data: { link: '/notifications' },
    });

    const clickPromises: Promise<unknown>[] = [];
    clickHandler!({
      notification: { data: { link: '/\\evil.example/steal' }, close },
      waitUntil: (p: Promise<unknown>) => clickPromises.push(p),
    });
    await Promise.all(clickPromises);

    expect(close).toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledWith(`${self.location.origin}/notifications`);
    addSpy.mockRestore();
  });

  it('serves a precached module script even when the stored copy varied on Origin (ignoreVary)', async () => {
    const stored = new Response('export {}');
    const match = vi.fn().mockResolvedValue(stored);
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue({ match }) });
    Object.defineProperty(self, '__WB_MANIFEST', { configurable: true, value: ['/assets/app.js'] });

    const listeners = new Map<string, (ev: unknown) => void>();
    const addSpy = vi
      .spyOn(self, 'addEventListener')
      .mockImplementation((type: string, cb: EventListenerOrEventListenerObject | null) => {
        if (typeof cb === 'function') listeners.set(type, cb as (ev: unknown) => void);
      });

    vi.resetModules();
    await import('./sw');

    const pending: Promise<unknown>[] = [];
    const respondWith = vi.fn((p: Promise<unknown>) => pending.push(p));
    const request = new Request(`${self.location.origin}/assets/app.js`, { headers: { Origin: 'null' } });
    listeners.get('fetch')!({ request, respondWith });
    const answer = await Promise.all(pending);

    expect(match).toHaveBeenCalledWith(request, { ignoreVary: true });
    expect(answer[0]).toBe(stored);
    addSpy.mockRestore();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(self, '__WB_MANIFEST');
  });

  it('activate prunes precache entries that are not in the current manifest (#57)', async () => {
    const origin = self.location.origin;
    const keys = [
      new Request(`${origin}/assets/app-NEW.js`),
      new Request(`${origin}/assets/app-OLD.js`),
      new Request(`${origin}/assets/Page-OLD.js`),
      new Request(`${origin}/index.html`),
    ];
    const del = vi.fn().mockResolvedValue(true);
    const cache = { keys: vi.fn().mockResolvedValue(keys), delete: del, addAll: vi.fn() };
    vi.stubGlobal('caches', {
      open: vi.fn().mockResolvedValue(cache),
      keys: vi.fn().mockResolvedValue(['bm-precache-v1', 'some-old-cache']),
      delete: vi.fn().mockResolvedValue(true),
    });
    Object.defineProperty(self, '__WB_MANIFEST', {
      configurable: true,
      value: [
        { url: '/assets/app-NEW.js', revision: null },
        { url: '/index.html', revision: 'abc' },
      ],
    });

    const listeners = new Map<string, (ev: unknown) => void>();
    const addSpy = vi
      .spyOn(self, 'addEventListener')
      .mockImplementation((type: string, cb: EventListenerOrEventListenerObject | null) => {
        if (typeof cb === 'function') listeners.set(type, cb as (ev: unknown) => void);
      });

    vi.resetModules();
    await import('./sw');

    const pending: Promise<unknown>[] = [];
    listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => pending.push(p) });
    await Promise.all(pending);

    expect(del.mock.calls.map((c) => new URL((c[0] as Request).url).pathname).sort()).toEqual([
      '/assets/Page-OLD.js',
      '/assets/app-OLD.js',
    ]);
    addSpy.mockRestore();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(self, '__WB_MANIFEST');
  });
});
