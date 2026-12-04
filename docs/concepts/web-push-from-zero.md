# Web Push from zero

> How standard Web Push works without Firebase: VAPID keys, Service Workers, browser push subscriptions, device cleanup on HTTP 410, and why iOS Safari requires installing the PWA first.

## What problem it solves

In-app notifications and Socket.io only work while the user has a BasaManager tab open. Tenants rarely keep their landlord's portal pinned in a browser tab all month—they want a lock-screen alert on their phone or desktop the moment a monthly rent bill is issued or a bKash claim is confirmed.

Previously, developers often pulled in proprietary SDKs like Firebase Cloud Messaging (FCM) on the client. With the W3C **Push API** and **VAPID** (Voluntary Application Server Identification), any web app can push encrypted messages directly to Chrome, Firefox, Edge, and Safari (iOS 16.4+ PWAs) using standard open protocols and zero third-party vendor lock-in.

## How it works here

1. **VAPID Key Pair (Server Identity)**:
   - On the server, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (`mailto:...`) are configured via environment variables ([`apps/api/src/config/env.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/env.ts)).
   - `GET /api/public-config` ([`apps/api/src/modules/health/health.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/health/health.controller.ts)) exposes only `vapidPublicKey` to the browser; `VAPID_PRIVATE_KEY` never leaves the backend/worker.
2. **Service Worker (`apps/web/src/sw.ts`)**:
   - [`apps/web/vite.config.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/vite.config.ts) compiles [`apps/web/src/sw.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.ts) with `VitePWA({ strategies: 'injectManifest' })`.
   - Even when all BasaManager tabs are closed, the browser wakes `sw.ts` on an incoming `push` event, parses `{ title, body, link, tag }` from `event.data.json()`, and calls `sw.registration.showNotification(title, { body, tag, data: { link } })`.
   - When the user taps the notification, the `notificationclick` listener closes it, checks `sw.clients.matchAll` to focus/navigate an existing BasaManager window (or calls `sw.clients.openWindow(targetUrl)`), restricting links to relative `/*` paths.
3. **Browser Subscription & Opt-In UX**:
   - [`apps/web/src/lib/push.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/push.ts) checks `isPushSupported()` (`serviceWorker`, `PushManager`, and `Notification` APIs present) and converts the URL-safe base64 `vapidPublicKey` into a `Uint8Array` (`urlBase64ToUint8Array`).
   - Calling `subscribeToPush(vapidPublicKey)` requests `Notification.requestPermission()` if `'default'`, waits for `navigator.serviceWorker.ready`, calls `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`, and extracts `{ endpoint, keys: { p256dh, auth } }` via `subscriptionToPayload`.
   - The client posts that payload to `POST /api/push/subscriptions` (`upsertPushSubscription` in [`notifications.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.service.ts)), which saves one row per device endpoint in `push_subscriptions`.
   - On [`HomePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx), tenants with at least one issued bill see a contextual opt-in card (dismissible via `localStorage` key `bm:push-optin-dismissed`); users can also toggle push per device anytime on [`AccountPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/AccountPage.tsx) (`#notifications`).
4. **Why iOS Safari Requires the Installed PWA**:
   - Apple only exposes `PushManager` and `Notification` on iOS (16.4+) when the site is opened **from the Home Screen** in standalone mode (`navigator.standalone === true` or `(display-mode: standalone)`), not inside an ordinary Safari browser tab.
   - `isIosSafariNotStandalone()` detects iOS Safari running outside standalone mode and replaces the "Turn on" button with step-by-step guidance ("Share → Add to Home Screen") instead of throwing a confusing unsupported error.
5. **Encrypted Sending & Automatic 404/410 Cleanup**:
   - In [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts), the worker authenticates with `webpush.setVapidDetails(subject, publicKey, privateKey)` and encrypts each payload using the device's `p256dh` public key and `auth` secret before posting to the browser vendor's push endpoint (Mozilla, Google FCM Web Push, Apple APNs Web Push).
   - If the user revoked permissions or uninstalled the browser, the push endpoint replies HTTP `404` or `410` (Gone). `runDeliverOutbox` catches `404`/`410`, deletes that `push_subscriptions` row, and moves on without failing the outbox delivery.

## Diagram

```mermaid
sequenceDiagram
  autonumber
  participant U as User (PWA)
  participant SW as Service Worker (sw.ts)
  participant API as Express API
  participant DB as PostgreSQL (push_subscriptions)
  participant W as Worker (deliverOutbox)
  participant Push as Browser Push Service (FCM / APNs / Mozilla)

  Note over U,DB: 1. Opt-in & device registration
  U->>API: GET /api/public-config
  API-->>U: { vapidPublicKey }
  U->>U: Notification.requestPermission() -> 'granted'
  U->>SW: registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  SW->>Push: Register browser endpoint
  Push-->>SW: PushSubscription { endpoint, keys: { p256dh, auth } }
  U->>API: POST /api/push/subscriptions
  API->>DB: UPSERT push_subscriptions (unique by endpoint)
  API-->>U: 201 Created

  Note over W,SW: 2. Sending a push notification (even when tab is closed)
  W->>DB: SELECT push_subscriptions WHERE user_id = ...
  W->>Push: webpush.sendNotification(sub, JSON payload) signed with VAPID private key
  alt Endpoint valid (201)
    Push-->>SW: Encrypted push frame
    SW->>U: showNotification(title, { body, data: { link } })
  else Endpoint expired / unsubscribed (404 or 410)
    Push-->>W: 410 Gone
    W->>DB: DELETE FROM push_subscriptions WHERE id = sub.id
  end
```

## Gotchas

1. **`userVisibleOnly: true` is mandatory**:
   Browsers forbid silent background push that hides UI from the user. Always pass `userVisibleOnly: true` to `pushManager.subscribe` and always call `sw.registration.showNotification(...)` inside the `push` event listener.
2. **One `users` account can have multiple `push_subscriptions`, and `endpoint` is globally unique**:
   A user may subscribe on both a laptop and a phone (2 rows for 1 `userId`). Conversely, if someone logs out and a second user logs in on the _same_ browser profile, `upsertPushSubscription` updates `userId` on the matching `endpoint` row so the previous user's alerts do not leak to the new user.
3. **Never delete an entire outbox row just because one phone returned 410**:
   A single user can have one active phone and one wiped browser. Handling `404`/`410` inside the per-subscription loop deletes only the dead device and lets the rest of the notification finish cleanly.
4. **HTTPS requirement on endpoints**:
   In `staging` and `prod`, `upsertPushSubscription` rejects non-`https:` push endpoints with `400 VALIDATION_FAILED`, preventing SSRF or cleartext push endpoint abuse (`http:` is permitted only in `dev`/`test` for local mocks).

## Where in code

- [`apps/web/src/sw.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.ts): Service Worker precaching, `push` listener, and `notificationclick` navigation.
- [`apps/web/src/lib/push.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/push.ts): `urlBase64ToUint8Array`, `isPushSupported`, `isIosSafariNotStandalone`, `subscribeToPush`, `unsubscribeFromPush`.
- [`apps/web/src/pages/tenant/HomePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx) & [`apps/web/src/pages/shared/AccountPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/AccountPage.tsx): Opt-in card, iOS standalone hint, and device push switch.
- [`apps/api/src/modules/notifications/notifications.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.service.ts): `upsertPushSubscription` and `deletePushSubscription`.
- [`apps/worker/src/jobs/deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): `resolvePushSender` (`web-push`), `lastSuccessAt` updates, and `404`/`410` cleanup.
- [`apps/web/src/lib/push.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/push.test.ts) & [`apps/api/test/notifications/outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts): Unit and integration tests.

## Self-check

<details>
<summary>1. What do the <code>p256dh</code> and <code>auth</code> fields inside a push subscription do?</summary>
They are the browser's P-256 ECDH public key and authentication secret. The worker uses them with <code>web-push</code> to end-to-end encrypt the notification payload so the browser vendor's push relay (Google/Apple/Mozilla) can route the message without reading its contents.
</details>

<details>
<summary>2. Why does BasaManager show "Add to Home Screen" instructions on iPhone Safari instead of a "Turn on notifications" button?</summary>
iOS Safari only exposes the Push API (<code>PushManager</code> and <code>Notification</code>) when a web app is launched as an installed standalone PWA from the Home Screen. In a normal Safari tab, requesting push fails because those APIs are hidden.
</details>

<details>
<summary>3. What happens when a user clicks a Web Push notification while BasaManager is already open in a background tab?</summary>
The Service Worker's <code>notificationclick</code> listener closes the toast, finds the open same-origin window via <code>sw.clients.matchAll</code>, focuses it, and navigates it directly to <code>data.link</code> (e.g. <code>/t/bills/&lt;id&gt;</code>) instead of opening a duplicate tab.
</details>

<details>
<summary>4. How does the backend keep the <code>push_subscriptions</code> table from filling up with dead browsers?</summary>
Whenever <code>webpush.sendNotification</code> returns HTTP <code>404</code> or <code>410</code> (indicating the browser subscription expired or was revoked), <code>runDeliverOutbox</code> deletes that <code>push_subscriptions</code> row immediately.
</details>
