import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  urlBase64ToUint8Array,
  isPushSupported,
  isIosSafariNotStandalone,
  getCurrentPushSubscription,
  subscribeToPush,
  unsubscribeFromPush,
} from './push';

describe('push utilities', () => {
  const originalNavigator = globalThis.navigator;
  const originalPushManager = (window as unknown as { PushManager?: unknown }).PushManager;
  const originalNotification = (window as unknown as { Notification?: unknown }).Notification;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
    if (originalPushManager === undefined) {
      delete (window as unknown as { PushManager?: unknown }).PushManager;
    } else {
      (window as unknown as { PushManager?: unknown }).PushManager = originalPushManager;
    }
    if (originalNotification === undefined) {
      delete (window as unknown as { Notification?: unknown }).Notification;
    } else {
      (window as unknown as { Notification?: unknown }).Notification = originalNotification;
    }
  });

  describe('urlBase64ToUint8Array', () => {
    it('decodes URL-safe base64 without padding to Uint8Array', () => {
      // "Hello!" in base64url is "SGVsbG8h"
      const bytes = urlBase64ToUint8Array('SGVsbG8h');
      expect(Array.from(bytes)).toEqual([72, 101, 108, 108, 111, 33]);
    });

    it('handles - and _ URL-safe characters and missing = padding', () => {
      // bytes [251, 255, 191] -> base64 "+/+/" -> base64url "-_-_" -> unpadded "-_-_"
      // bytes [251, 239] -> base64 "++8=" -> base64url "--8"
      const bytes = urlBase64ToUint8Array('--8');
      expect(Array.from(bytes)).toEqual([251, 239]);
    });
  });

  describe('isPushSupported', () => {
    it('returns false when PushManager or serviceWorker is unavailable', () => {
      delete (window as unknown as { PushManager?: unknown }).PushManager;
      expect(isPushSupported()).toBe(false);
    });

    it('returns true when serviceWorker, PushManager, and Notification exist', () => {
      Object.defineProperty(globalThis, 'navigator', {
        value: { ...originalNavigator, serviceWorker: {} },
        configurable: true,
        writable: true,
      });
      (window as unknown as { PushManager: unknown }).PushManager = function PushManager() {};
      (window as unknown as { Notification: unknown }).Notification = function Notification() {};
      expect(isPushSupported()).toBe(true);
    });
  });

  describe('isIosSafariNotStandalone', () => {
    it('returns true for iPhone Safari when not installed as standalone', () => {
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          maxTouchPoints: 5,
          standalone: false,
        },
        configurable: true,
        writable: true,
      });
      expect(isIosSafariNotStandalone()).toBe(true);
    });

    it('returns false for iPhone Safari when running in standalone mode', () => {
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
          maxTouchPoints: 5,
          standalone: true,
        },
        configurable: true,
        writable: true,
      });
      expect(isIosSafariNotStandalone()).toBe(false);
    });

    it('returns false for Chrome on iOS (CriOS) and desktop browsers', () => {
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.0.0 Mobile/15E148 Safari/604.1',
          maxTouchPoints: 5,
        },
        configurable: true,
        writable: true,
      });
      expect(isIosSafariNotStandalone()).toBe(false);

      Object.defineProperty(globalThis, 'navigator', {
        value: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36',
          maxTouchPoints: 0,
        },
        configurable: true,
        writable: true,
      });
      expect(isIosSafariNotStandalone()).toBe(false);
    });
  });

  describe('subscription lifecycle', () => {
    const mockSubscription = {
      endpoint: 'https://push.example.com/sub/123',
      toJSON: () => ({
        endpoint: 'https://push.example.com/sub/123',
        keys: {
          p256dh: 'p256dh-key',
          auth: 'auth-key',
        },
      }),
      unsubscribe: vi.fn().mockResolvedValue(true),
    };

    const setupPushEnv = (
      permission: NotificationPermission = 'granted',
      existingSub: typeof mockSubscription | null = null,
    ) => {
      const pushManager = {
        getSubscription: vi.fn().mockResolvedValue(existingSub),
        subscribe: vi.fn().mockResolvedValue(mockSubscription),
      };
      const registration = { pushManager };
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          ...originalNavigator,
          serviceWorker: {
            getRegistration: vi.fn().mockResolvedValue(registration),
            ready: Promise.resolve(registration),
          },
        },
        configurable: true,
        writable: true,
      });
      (window as unknown as { PushManager: unknown }).PushManager = function PushManager() {};
      (window as unknown as { Notification: unknown }).Notification = {
        permission,
        requestPermission: vi.fn().mockResolvedValue('granted'),
      };
      return { pushManager, registration };
    };

    it('getCurrentPushSubscription returns active subscription', async () => {
      setupPushEnv('granted', mockSubscription);
      const sub = await getCurrentPushSubscription();
      expect(sub).toBe(mockSubscription);
    });

    it('subscribeToPush requests permission and subscribes with VAPID key', async () => {
      const { pushManager } = setupPushEnv('default', null);
      const payload = await subscribeToPush('SGVsbG8h');

      expect(Notification.requestPermission).toHaveBeenCalledTimes(1);
      expect(pushManager.subscribe).toHaveBeenCalledWith({
        userVisibleOnly: true,
        applicationServerKey: expect.any(Uint8Array),
      });
      expect(payload).toEqual({
        endpoint: 'https://push.example.com/sub/123',
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      });
    });

    it('subscribeToPush throws when permission is denied', async () => {
      setupPushEnv('denied', null);
      await expect(subscribeToPush('SGVsbG8h')).rejects.toThrow(/permission/i);
    });

    it('unsubscribeFromPush unsubscribes and returns endpoint', async () => {
      setupPushEnv('granted', mockSubscription);
      const endpoint = await unsubscribeFromPush();
      expect(mockSubscription.unsubscribe).toHaveBeenCalledTimes(1);
      expect(endpoint).toBe('https://push.example.com/sub/123');
    });

    it('unsubscribeFromPush returns null when not subscribed', async () => {
      setupPushEnv('granted', null);
      const endpoint = await unsubscribeFromPush();
      expect(endpoint).toBeNull();
    });
  });
});
