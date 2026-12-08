import type { PublicConfig } from '@bm/shared';

/** Strips cookies, headers and bodies from an event before it is sent. */
export function scrubEvent<T extends { request?: { cookies?: unknown; headers?: unknown; data?: unknown } }>(
  event: T,
): T {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.headers;
    delete event.request.data;
  }
  return event;
}

export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
} as const;

/** At most this many errors wait for the SDK; later ones are dropped (a crash loop must not eat memory). */
export const MAX_QUEUED_ERRORS = 20;

type SentryModule = typeof import('@sentry/react');

/**
 * `pending` until the public config says whether there is a DSN; then `ready` (SDK loaded and initialised) or `off`
 * (no DSN: the SDK is never downloaded and nothing is kept).
 */
let state: 'pending' | 'ready' | 'off' = 'pending';
let sdk: SentryModule | null = null;
const queue: unknown[] = [];

function enqueue(err: unknown): void {
  if (state === 'off' || queue.length >= MAX_QUEUED_ERRORS) return;
  queue.push(err);
}

function onEarlyError(event: ErrorEvent): void {
  enqueue(event.error ?? event.message);
}

function onEarlyRejection(event: PromiseRejectionEvent): void {
  enqueue(event.reason);
}

function removeEarlyListeners(): void {
  window.removeEventListener('error', onEarlyError);
  window.removeEventListener('unhandledrejection', onEarlyRejection);
}

/**
 * Call first in main.tsx, before the app renders: errors thrown while the public config and the lazy SDK load are
 * queued (bounded) and replayed once Sentry is ready, instead of being lost. Sentry's own global handlers take over
 * after init.
 */
export function installEarlyErrorCapture(): void {
  if (state !== 'pending') return;
  window.addEventListener('error', onEarlyError);
  window.addEventListener('unhandledrejection', onEarlyRejection);
}

/**
 * Starts Sentry in the browser. The DSN is not baked into the build: it comes from `/api/public-config`, so the
 * same image runs in staging and prod. The release (git SHA) is baked at build time (`VITE_RELEASE`) because the
 * source maps uploaded to Sentry in CI are keyed by it. No DSN = off: the SDK is never fetched and the queue is
 * dropped.
 */
export async function initSentry(config: Pick<PublicConfig, 'appEnv' | 'sentryDsn'>): Promise<boolean> {
  if (!config.sentryDsn) {
    state = 'off';
    queue.length = 0;
    removeEarlyListeners();
    return false;
  }
  // Loaded on demand (V16 Lighthouse): the SDK is ~100 kB that no first paint needs, and with no DSN it is never fetched.
  const Sentry = await import('@sentry/react');
  Sentry.init({
    dsn: config.sentryDsn,
    release: import.meta.env.VITE_RELEASE || undefined,
    environment: config.appEnv,
    // Privacy: collect no user info, cookies, headers, bodies or query strings (user context = user id only, set later).
    dataCollection: { ...SENTRY_DATA_COLLECTION, httpBodies: [] },
    tracesSampleRate: 0.1,
    beforeSend: scrubEvent,
  });
  sdk = Sentry;
  state = 'ready';
  removeEarlyListeners();
  for (const err of queue.splice(0)) Sentry.captureException(err);
  return true;
}

/**
 * Reports an error the UI caught (e.g. a route error boundary). Before Sentry is ready it waits in the bounded queue;
 * with no DSN it is dropped. It never downloads the SDK by itself.
 */
export function captureError(err: unknown): void {
  if (state === 'ready' && sdk) sdk.captureException(err);
  else enqueue(err);
}

/** Test only: back to the state at page load. */
export function resetSentryForTest(): void {
  state = 'pending';
  sdk = null;
  queue.length = 0;
  removeEarlyListeners();
}
