import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/react';
import {
  MAX_QUEUED_ERRORS,
  SENTRY_DATA_COLLECTION,
  captureError,
  initSentry,
  installEarlyErrorCapture,
  resetSentryForTest,
  scrubEvent,
} from './sentry';

vi.mock('@sentry/react', () => ({ init: vi.fn(), captureException: vi.fn() }));

const DSN = { appEnv: 'test', sentryDsn: 'https://k@example.ingest.sentry.io/1' } as never;
const NO_DSN = { appEnv: 'test', sentryDsn: null } as never;

describe('web sentry privacy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSentryForTest();
  });

  it('scrubEvent removes cookies, headers and bodies', () => {
    const out = scrubEvent({
      request: { url: '/x', cookies: { a: 'b' }, headers: { c: 'd' }, data: { p: 1 } },
    });
    expect(out.request).toEqual({ url: '/x' });
  });

  it('collects nothing personal by default', () => {
    expect(SENTRY_DATA_COLLECTION).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      urlQueryParams: false,
    });
    expect(SENTRY_DATA_COLLECTION.httpBodies).toEqual([]);
  });

  it('passes every collection switch off and the scrubber to Sentry.init when a DSN is given', async () => {
    await expect(
      initSentry({ appEnv: 'test', sentryDsn: 'https://k@example.ingest.sentry.io/1' } as never),
    ).resolves.toBe(true);
    const opts = vi.mocked(Sentry.init).mock.calls[0]![0]!;
    expect(opts.dataCollection).toEqual(SENTRY_DATA_COLLECTION);
    expect(opts.beforeSend).toBe(scrubEvent);
  });

  it('stays off without a DSN', async () => {
    await expect(initSentry({ appEnv: 'test', sentryDsn: null } as never)).resolves.toBe(false);
  });
});

describe('web sentry early capture (PR #51 follow-up)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSentryForTest();
  });

  it('queues window errors and unhandled rejections before init and replays them once ready', async () => {
    installEarlyErrorCapture();
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const boom = new Error('boom at start-up');
    window.dispatchEvent(new ErrorEvent('error', { error: boom, message: boom.message }));
    const rejection = Object.assign(new Event('unhandledrejection'), { reason: 'rejected early' });
    window.dispatchEvent(rejection);
    captureError('caught by a route boundary');
    expect(Sentry.captureException).not.toHaveBeenCalled();

    await expect(initSentry(DSN)).resolves.toBe(true);
    expect(vi.mocked(Sentry.captureException).mock.calls.map((c) => c[0])).toEqual([
      boom,
      'rejected early',
      'caught by a route boundary',
    ]);

    // After init errors go straight to the SDK, and the early listeners are gone (Sentry's own take over).
    expect(removeSpy).toHaveBeenCalledWith('error', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('unhandledrejection', expect.any(Function));
    captureError('later');
    expect(vi.mocked(Sentry.captureException).mock.calls.map((c) => c[0])).toEqual([
      boom,
      'rejected early',
      'caught by a route boundary',
      'later',
    ]);
  });

  it('keeps at most MAX_QUEUED_ERRORS before the SDK is ready', async () => {
    for (let i = 0; i < MAX_QUEUED_ERRORS + 15; i++) captureError(`e${i}`);
    await initSentry(DSN);
    expect(Sentry.captureException).toHaveBeenCalledTimes(MAX_QUEUED_ERRORS);
    expect(vi.mocked(Sentry.captureException).mock.calls[0]![0]).toBe('e0');
  });

  it('with no DSN drops the queue, never initialises and never sends (the SDK is not fetched)', async () => {
    installEarlyErrorCapture();
    captureError('before config');
    await expect(initSentry(NO_DSN)).resolves.toBe(false);
    captureError('after config');
    expect(Sentry.init).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });
});
