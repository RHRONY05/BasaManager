interface PrecacheEntry {
  url: string;
  revision: string | null;
}

interface SwExtendableEvent extends Event {
  waitUntil(f: Promise<unknown>): void;
}

interface SwFetchEvent extends SwExtendableEvent {
  readonly request: Request;
  respondWith(r: Response | Promise<Response>): void;
}

interface SwPushMessageData {
  json(): unknown;
  text(): string;
}

interface SwPushEvent extends SwExtendableEvent {
  readonly data: SwPushMessageData | null;
}

interface SwNotification {
  readonly data: unknown;
  close(): void;
}

interface SwNotificationEvent extends SwExtendableEvent {
  readonly notification: SwNotification;
}

interface SwWindowClient {
  readonly url: string;
  focus(): Promise<SwWindowClient>;
  navigate?(url: string): Promise<SwWindowClient | null>;
}

interface SwClients {
  claim(): Promise<void>;
  matchAll(options?: {
    type?: 'window' | 'worker' | 'sharedworker' | 'all';
    includeUncontrolled?: boolean;
  }): Promise<SwWindowClient[]>;
  openWindow(url: string): Promise<SwWindowClient | null>;
}

interface SwNotificationOptions {
  body?: string;
  tag?: string;
  data?: unknown;
}

interface SwRegistration {
  showNotification(title: string, options?: SwNotificationOptions): Promise<void>;
}

interface SwGlobalScope {
  readonly __WB_MANIFEST: Array<PrecacheEntry | string>;
  readonly location: Location;
  readonly registration: SwRegistration;
  readonly clients: SwClients;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: SwExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: SwFetchEvent) => void): void;
  addEventListener(type: 'push', listener: (event: SwPushEvent) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: SwNotificationEvent) => void): void;
}

const sw = self as unknown as Partial<SwGlobalScope>;
const PRECACHE_NAME = 'bm-precache-v1';

/**
 * Validates and normalizes a notification link so only same-origin relative paths are accepted.
 */
export function sanitizeSameOriginPath(link: unknown, origin: string, fallback = '/notifications'): string {
  if (typeof link !== 'string') return fallback;
  const trimmed = link.trim();
  if (!trimmed.startsWith('/')) return fallback;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.includes('\\')) {
    return fallback;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return fallback;
    }
  }
  try {
    const resolved = new URL(trimmed, origin);
    if (resolved.origin !== origin) {
      return fallback;
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * Deletes every precache entry that is not in the current manifest (#57). Each release has new content-hashed
 * assets under the same cache name, so without this every deploy's bundle would pile up in the installed PWA.
 * An old tab that still needs a lazy chunk of its release can no longer get it: the deploy replaced the old hashed
 * files on the server, so that network fetch fails and the tab needs a reload (the same as without a service worker).
 * Exported for the unit test.
 */
export async function prunePrecache(current: ReadonlySet<string>): Promise<number> {
  const cache = await caches.open(PRECACHE_NAME);
  const stale = (await cache.keys()).filter((req) => !current.has(new URL(req.url).pathname));
  await Promise.all(stale.map((req) => cache.delete(req)));
  return stale.length;
}

function precacheAndRoute(entries: readonly (PrecacheEntry | string)[]): void {
  const origin = sw.location?.origin ?? 'https://localhost';
  const urls = entries
    .map((entry) => (typeof entry === 'string' ? entry : entry.url))
    .map((url) => new URL(url, origin).pathname);
  const precacheSet = new Set(urls);

  sw.addEventListener?.('install', (event: SwExtendableEvent) => {
    event.waitUntil(
      (async () => {
        if (urls.length > 0) {
          const cache = await caches.open(PRECACHE_NAME);
          await cache.addAll(urls);
        }
        await sw.skipWaiting?.();
      })(),
    );
  });

  sw.addEventListener?.('activate', (event: SwExtendableEvent) => {
    event.waitUntil(
      (async () => {
        const cacheKeys = await caches.keys();
        await Promise.all(cacheKeys.filter((key) => key !== PRECACHE_NAME).map((key) => caches.delete(key)));
        await prunePrecache(precacheSet);
        await sw.clients?.claim();
      })(),
    );
  });

  sw.addEventListener?.('fetch', (event: SwFetchEvent) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    const origin = sw.location?.origin ?? '';
    const url = new URL(request.url);
    if (url.origin !== origin) return;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io')) return;

    if (precacheSet.has(url.pathname)) {
      event.respondWith(
        (async () => {
          const cache = await caches.open(PRECACHE_NAME);
          // ignoreVary: the static server answers `Vary: Origin`, and a module script's request carries an Origin the
          // stored copy was not fetched with, so a strict match misses and the shell breaks offline.
          const cached = await cache.match(request, { ignoreVary: true });
          if (cached) return cached;
          const response = await fetch(request);
          if (response.ok) {
            await cache.put(request, response.clone());
          }
          return response;
        })(),
      );
      return;
    }

    if (request.mode === 'navigate') {
      event.respondWith(
        (async () => {
          try {
            return await fetch(request);
          } catch {
            const cache = await caches.open(PRECACHE_NAME);
            const fallback = (await cache.match('/index.html')) ?? (await cache.match('/'));
            if (fallback) return fallback;
            return Response.error();
          }
        })(),
      );
    }
  });
}

precacheAndRoute((self as unknown as Partial<SwGlobalScope>).__WB_MANIFEST ?? []);

sw.addEventListener?.('push', (event: SwPushEvent) => {
  let title = 'BasaManager';
  let body = '';
  let link = '/notifications';
  let tag: string | undefined;
  const origin = sw.location?.origin ?? 'https://localhost';

  if (event.data) {
    try {
      const payload = event.data.json() as {
        title?: unknown;
        body?: unknown;
        link?: unknown;
        tag?: unknown;
        id?: unknown;
      };
      if (typeof payload.title === 'string' && payload.title.trim()) {
        title = payload.title;
      }
      if (typeof payload.body === 'string') {
        body = payload.body;
      }
      link = sanitizeSameOriginPath(payload.link, origin);
      if (typeof payload.tag === 'string') {
        tag = payload.tag;
      } else if (typeof payload.id === 'string') {
        tag = payload.id;
      }
    } catch {
      const text = event.data.text();
      if (text) {
        body = text;
      }
    }
  }

  if (sw.registration) {
    event.waitUntil(
      sw.registration.showNotification(title, {
        body,
        tag,
        data: { link },
      }),
    );
  }
});

sw.addEventListener?.('notificationclick', (event: SwNotificationEvent) => {
  event.notification.close();
  const data = event.notification.data as { link?: unknown } | undefined;
  const origin = sw.location?.origin ?? 'https://localhost';
  const targetPath = sanitizeSameOriginPath(data?.link, origin);
  const targetUrl = new URL(targetPath, origin).href;

  const clients = sw.clients;
  if (!clients) return;

  event.waitUntil(
    (async () => {
      const windowClients = await clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windowClients) {
        if (client.url.startsWith(origin) && 'focus' in client) {
          await client.focus();
          if (typeof client.navigate === 'function') {
            await client.navigate(targetUrl);
          }
          return;
        }
      }
      await clients.openWindow(targetUrl);
    })(),
  );
});
