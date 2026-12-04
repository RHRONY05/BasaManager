import type { PushSubscriptionRequest } from '@bm/shared';

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(new ArrayBuffer(rawData.length));
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isIosSafariNotStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos = /iP(ad|hone|od)/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  if (!isIos) return false;

  const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  if (isOtherBrowser) return false;

  const isStandalone =
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone) ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches);

  return !isStandalone;
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  if (typeof navigator.serviceWorker.getRegistration === 'function') {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return null;
    return reg.pushManager.getSubscription();
  }
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

function arrayBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function subscriptionToPayload(subscription: PushSubscription): PushSubscriptionRequest {
  const json = typeof subscription.toJSON === 'function' ? subscription.toJSON() : undefined;
  let p256dh = json?.keys?.p256dh;
  let auth = json?.keys?.auth;

  if (!p256dh && typeof subscription.getKey === 'function') {
    const key = subscription.getKey('p256dh');
    if (key) p256dh = arrayBufferToBase64Url(key);
  }
  if (!auth && typeof subscription.getKey === 'function') {
    const key = subscription.getKey('auth');
    if (key) auth = arrayBufferToBase64Url(key);
  }

  if (!p256dh || !auth) {
    throw new Error('Push subscription is missing encryption keys');
  }

  return {
    endpoint: subscription.endpoint,
    keys: {
      p256dh,
      auth,
    },
  };
}

export async function subscribeToPush(vapidPublicKey: string): Promise<PushSubscriptionRequest> {
  if (!isPushSupported()) {
    throw new Error('Push notifications are not supported on this device');
  }
  if (!vapidPublicKey) {
    throw new Error('Push notifications are not configured');
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted');
  }

  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    }));

  return subscriptionToPayload(subscription);
}

export async function unsubscribeFromPush(): Promise<string | null> {
  const subscription = await getCurrentPushSubscription();
  if (!subscription) return null;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();
  return endpoint;
}
