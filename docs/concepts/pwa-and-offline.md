# PWA and offline behaviour

> **Written in task V17 from the V16 code.** A PWA (progressive web app) is a normal website that a browser can install like an app and that keeps working at least a little when the network drops. This page explains what BasaManager does for that, and just as clearly what it does not do.

## What problem it solves

Tenants open BasaManager on a phone, often on a weak connection, and want to pay or check a bill from the home screen. Three things have to work:

1. The browser must be able to **install** the app (an icon, a name, a full-screen window).
2. When the connection drops, the app must not turn into the browser's dinosaur page. It should open, say it is offline, and not let anyone press a button that would lose their work.
3. Push notifications need a service worker anyway (see [Web Push from zero](/concepts/web-push-from-zero)).

What it does **not** do: it does not store bills, payments or any API answer for offline use, and it does not queue writes to send later. Money data is never shown from an old cache.

## How it works here

**The manifest.** `VitePWA` in [`apps/web/vite.config.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/vite.config.ts) generates the web app manifest: name, `display: 'standalone'`, `start_url: '/'`, theme and background colours, and three icons from `apps/web/public/icons/` (192 px, 512 px and a 512 px maskable one; an Apple touch icon is added through `includeAssets`). Before V16 there were no icons at all, so browsers refused to offer installation.

**The service worker.** `strategies: 'injectManifest'` means we write our own worker, [`apps/web/src/sw.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.ts), and the build injects the list of built files (`__WB_MANIFEST`). The worker:

- on `install`, downloads every listed file into one cache, `bm-precache-v1`, and calls `skipWaiting()`;
- on `activate`, deletes every other cache and claims open tabs (`registerType: 'autoUpdate'` makes a new version replace the old one without asking);
- on `fetch`, handles only same-origin `GET` requests and **never** touches `/api/` or `/socket.io`. A listed file is answered from the cache. A page navigation tries the network first and, if that fails, serves the cached `/index.html` (the app shell);
- handles `push` and `notificationclick` (links are checked by `sanitizeSameOriginPath` so a push can only open a page of this app).

**The `ignoreVary` fix.** The static server answers with `Vary: Origin`. A module script request carries an `Origin` header that the stored copy was not fetched with, so a strict cache lookup missed and the shell broke offline. The lookup now uses `cache.match(request, { ignoreVary: true })`. A browser test found this, not a user.

**Telling the user.** [`OfflineBanner`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/OfflineBanner.tsx) shows a "You're offline" bar (role `status`) while `navigator.onLine` is false, driven by the `online` and `offline` window events.

**No offline writes.** [`OfflineWriteLock`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/OfflineWriteLock.tsx) is mounted once in `apps/web/src/app/providers.tsx`. While offline it disables every `button[type="submit"]` and every `button[data-writes]`, including ones that appear later (a `MutationObserver` watches the page). It marks the buttons it disabled with `data-offline-locked` and enables only those when the connection returns, so it never re-enables a button the app itself had disabled.

## Diagram

```mermaid
flowchart TD
  B["Browser asks for a file or page"] --> SW{"Service worker<br/>sw.ts"}
  SW -->|"/api/* or /socket.io"| NET1["Straight to the network<br/>(never cached)"]
  SW -->|"built file in bm-precache-v1"| CACHE["Answer from cache<br/>(ignoreVary: true)"]
  SW -->|"page navigation"| TRY{"Network works?"}
  TRY -->|yes| NET2["Fresh page"]
  TRY -->|no| SHELL["Cached /index.html<br/>(app shell)"]
  SHELL --> BAN["OfflineBanner shows<br/>OfflineWriteLock disables submit buttons"]

  classDef ours fill:#BFE3FD,stroke:none,color:#1f1f1f
  classDef ok fill:#C9F2D6,stroke:none,color:#1f1f1f
  classDef warn fill:#FFF1B8,stroke:none,color:#1f1f1f
  class SW,TRY ours
  class CACHE,NET2,NET1 ok
  class SHELL,BAN warn
```

## Gotchas

- **The shell is cached, the data is not.** Offline, the page opens but every list stays on whatever TanStack Query already holds in memory, or shows its error state. That is intended: an old balance shown as current is worse than a clear error.
- **A new deploy needs one reload to take over.** `skipWaiting` and `claim` make it quick, but a tab that was open before the deploy still runs the old JavaScript until it reloads.
- **Cache name changes clean up.** Anything not named `bm-precache-v1` is deleted on activate. If you rename the cache, old copies disappear on the next visit, which is what you want.
- **iOS Safari** only allows push and some install features once the app is added to the home screen (see the Web Push page).
- **Blocking submit buttons is a guard, not security.** The server still validates every request. The lock only stops a user from losing typed data against a dead connection.

## Where in code

- [`apps/web/vite.config.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/vite.config.ts): the manifest and `VitePWA` settings.
- [`apps/web/src/sw.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.ts): precache, fetch rules, push, notification click.
- [`apps/web/src/components/ui/OfflineBanner.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/OfflineBanner.tsx) and [`apps/web/src/components/ui/OfflineWriteLock.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/OfflineWriteLock.tsx).
- Tests: [`apps/web/src/sw.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.test.ts) ("serves a precached module script even when the stored copy varied on Origin (ignoreVary)"), [`apps/web/src/components/ui/OfflineWriteLock.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/OfflineWriteLock.test.tsx) ("disables submit and data-writes buttons offline, and restores only those it disabled") and [`tests/e2e/pwa.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/pwa.spec.ts) (valid manifest and icons, the worker controls the page, offline banner and shell).

## Self-check

<details>
<summary>1. Which requests does the service worker never answer from the cache, and why?</summary>
Anything under <code>/api/</code> and <code>/socket.io</code>. They carry live money and session data; a cached answer could show a wrong balance or a stale login state.
</details>

<details>
<summary>2. What happens if a tenant loses signal while a payment form is open?</summary>
The banner appears and <code>OfflineWriteLock</code> disables the form's submit button, so nothing is sent into the void. When the connection returns, the lock re-enables only the buttons it had disabled and the tenant can submit. Nothing was queued, so nothing can be sent twice.
</details>

<details>
<summary>3. What happens if you open BasaManager offline for the very first time, before any visit?</summary>
There is no service worker yet and nothing cached, so the browser shows its own offline page. The shell is only available after one online visit has installed the worker and filled <code>bm-precache-v1</code>.
</details>

<details>
<summary>4. Why did the offline shell break before V16 even though a worker existed?</summary>
The static server sent <code>Vary: Origin</code>, so a module script request (which has an <code>Origin</code> header) did not match the stored copy and the cache lookup missed. <code>ignoreVary: true</code> fixed it.
</details>

<details>
<summary>5. Why is the offline lock a single component and not a flag in every form?</summary>
One <code>MutationObserver</code> covers every current and future page and dialog, and one place decides what counts as a write (<code>button[type="submit"]</code> or <code>button[data-writes]</code>). A flag per form would be forgotten somewhere.
</details>
