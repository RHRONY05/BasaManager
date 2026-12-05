# Notifications

> In-app notification bell with real-time Socket.io updates, React Email delivery over SMTP, standard Web Push (VAPID), per-type channel preferences, and scheduled bill reminders. Written in task V11 (stories N1 to N4, B5) from the merged code and its tests. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

BasaManager turns domain events (issuing a bill, confirming a payment, applying a late fee, posting a notice, or triggering a password reset) and scheduled reminders into reliable multi-channel alerts across **in-app notifications**, **email**, and **Web Push**.

1. **Transactional outbox**: API services and worker jobs never fire emails or push calls mid-request. Instead, they insert a row into `outbox` inside the same PostgreSQL transaction (`tx.outboxMessage.createMany`), guaranteeing the notification exists if and only if the domain change committed.
2. **Async multi-channel worker**: Every 15 seconds, [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) (`runDeliverOutbox`) claims up to 50 pending rows with `FOR UPDATE SKIP LOCKED`, resolves org-scoped target recipients and per-user channel preferences (`resolvePreferences`), writes in-app `notifications` rows atomically with a compare-and-set progress checkpoint, publishes Socket.io events through the Redis emitter (`notification:new`, `bill:updated`, `payment:updated`), sends React Email over SMTP (`renderOutboxEmail`) with per-recipient resume tracking, and delivers Web Push (`web-push`) best-effort.
3. **Live UI & preferences**: Signed-in tabs maintain an authenticated Socket.io connection in [`RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx) (automatically refreshing expired access cookies and backing off on auth `connect_error`) that refreshes [`NotificationBell.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/NotificationBell.tsx) and [`NotificationsPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/NotificationsPage.tsx) without page reloads. Users toggle per-type channel switches on [`AccountPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/AccountPage.tsx) and opt devices into Web Push from [`HomePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx) or `/account#notifications`.
4. **Scheduled bill reminders**: Every day at `09:00` Asia/Dhaka time, [`issueReminders.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts) (`runIssueReminders`) queues `bill.reminder` events for unpaid bills at `-3`, `0`, `+1`, and `+7` days from `dueDate`, deduplicated in Redis and enforced in PostgreSQL by the `outbox_reminder_dedupe` partial unique index (`ON CONFLICT DO NOTHING`).

Stories from `.agent/01-PRODUCT.md`:

- **N1**: Live in-app notifications with unread counter badge, bell popover, `/notifications` cursor-paginated feed, mark read, and mark all read.
- **N2**: Standard Web Push (VAPID) with per-device opt-in, Service Worker display/click navigation, and iOS standalone PWA guidance.
- **N3**: Branded HTML + plain-text emails for all 17 `NOTIFICATION_TYPES` via React Email and SMTP.
- **N4**: Per-type, per-channel user preferences (`in_app`, `email`, `push`), with security and system types locked on.
- **B5**: Automated payment reminders 3 days before due date, on the due day, 1 day overdue, and 7 days overdue.

## 2. Explain it in 2 minutes

> "When a landlord issues a monthly rent bill or confirms a bKash payment, sending emails and push notifications straight inside the HTTP handler would be slow and fragile—if the mail server hiccups, the request hangs or the bill saves without the tenant ever being told.
>
> Instead, BasaManager uses the **transactional outbox pattern**. Inside the exact same Postgres transaction that marks the bill `issued`, the API inserts a row into an `outbox` table using `createMany`. If the transaction rolls back, the outbox row vanishes too; if it commits, delivery is guaranteed.
>
> Our background worker wakes up every 15 seconds, claims up to 50 rows using `FOR UPDATE SKIP LOCKED` so multiple workers never grab the same message, and looks up who should receive it and which channels they enabled. Security emails like password resets and invites are locked so nobody can accidentally turn them off.
>
> For each recipient, the worker first writes in-app `notifications` rows atomically with a compare-and-set progress checkpoint on the claimed outbox row and emits `notification:new` / `bill:updated` over Socket.io (so channel failures never starve the in-app bell). It then renders a React Email template and sends it over SMTP (Mailpit in dev/test, Resend in production) with 20-second timeouts—recording each delivered recipient so retries only re-send failed emails—and dispatches Web Push best-effort per device with 10-second timeouts, deleting expired subscriptions on HTTP 404/410 and logging other push errors without failing the row.

## 3. Level 0 diagram

![Notifications & Real-Time, level 0](../diagrams/notifications/l0-notifications.svg)

Data in: User domain actions (`bill.issued`, `payment.confirmed`, etc.), preference toggles, Web Push `PushSubscription` keys, and `Asia/Dhaka` cron ticks (`deliverOutbox`, `issueReminders`, `applyLateFees`).  
Data out: Real-time Socket.io events + in-app bell feed, React Email MIME messages over SMTP, and encrypted Web Push notifications via VAPID.  
Postgres stores `outbox`, `notifications`, `notification_preferences`, and `push_subscriptions`; Redis carries Socket.io pub/sub frames, job locks, and reminder deduplication keys.

## 4. Level 1 diagram

![Notification Pipeline, level 1: Outbox to Channels](../diagrams/notifications/l1-notifications.svg)

The pipeline moves through four stages:

1. **Enqueue (`Domain Tx / Cron`)**: Services and cron jobs write `outbox` rows via `tx.outboxMessage.createMany` inside the domain transaction (`bm_app` only has `INSERT` on `outbox`). In `APP_ENV === 'test'`, `deliverOutboxNow` in [`mailer.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/mailer.ts) also sends synchronous auth/test mail to Mailpit; in `dev`, `staging`, and `prod`, only the worker delivers.
2. **Claim & Guard**: `runDeliverOutbox` recovers stale `processing` locks older than 5 minutes (incrementing `attempts` and marking rows `failed` at 5 attempts), claims up to 50 due non-PDF rows (`FOR UPDATE SKIP LOCKED`), refreshes `locked_at` per row with compare-and-set at processing start, and skips suspended organisations (except `org.suspended`). Pre-V11 pending auth rows (`20261204000000_outbox_mark_legacy_auth_done`) and stale pre-V11 backlog rows older than 24h (`20261204000200_outbox_settle_stale_legacy`) are settled as `done` at deploy time.
3. **Resolve & Per-Channel Fan-Out**: `resolveDeliveryPlan` verifies every entity ID within `orgId` (`findFirst({ where: { id, orgId } })`), filters explicit user targets by active org membership, resolves role-specific links (`/l/payments`, `/c/payments`, `/t/bills/:id`), and evaluates `resolvePreferences`. In-app `notifications` are committed first atomically with `_delivery` progress via compare-and-set (`where: { id, status: 'processing', lockedAt }`), Socket.io events emit after commit, emails send resumably per recipient (20s timeouts), and Web Push runs best-effort (10s timeout).
4. **Retry & Backoff**: Only email failures trigger row retry. Non-CAS-lost errors sanitize the error string (`sanitizeOutboxError`) and run a compare-and-set update scheduling exponential backoff across 5 attempts before marking `failed`.

## 5. Level 2 diagram

![Outbox Delivery, level 2: Batch Claim, Guards, Fan-Out & Retry](../diagrams/notifications/l2-outbox-delivery.svg)

Inside `runDeliverOutbox` ([`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts)):

1. **Stale Lock Recovery**: Recovers any row stuck in `status = 'processing'` with `locked_at < now - 5 minutes`, incrementing `attempts` and transitioning rows with `attempts + 1 >= 5` to `'failed'`, or resetting remaining rows to `'pending'` before claiming.
2. **Concurrent Batch Claim**: `WITH claimed AS (SELECT id FROM outbox WHERE status = 'pending' AND type <> 'pdf.render' AND next_attempt_at <= now ORDER BY created_at ASC LIMIT 50 FOR UPDATE SKIP LOCKED) UPDATE outbox ... SET status = 'processing', locked_at = date_trunc('milliseconds', now()) RETURNING ...`.
3. **Org Isolation & Suspension Guards**: Non-`org.suspended` rows for suspended orgs are marked `done` (CAS) and skipped; every org entity lookup filters `{ id, orgId: effectiveOrgId }` via `findFirst`, and missing/cross-org targets skip cleanly as `done` with a warning. Legacy pending auth rows (`20261204000000_outbox_mark_legacy_auth_done`) and stale backlog rows >24h (`20261204000200_outbox_settle_stale_legacy`) are settled at migration time.
4. **In-App First + Guarded Socket Emit + Resumable Email + Best-Effort Push**: In-app notifications commit first inside a CAS transaction. Socket.io emits are wrapped in a `try/catch` over a guarded `redis.publish` `.catch(...)` wrapper so emit failures never crash the worker or fail/retry the row. Email sends with 20s timeouts and persists each recipient's `emailKeys` via CAS `updateMany` so retries never re-send succeeded recipients. Web Push sends with a 10s timeout, deletes `404`/`410` subscriptions, and logs any other push error (`{ subscriptionId, statusCode }`, never endpoint or keys) before continuing.
5. **CAS Completion & 5-Attempt Backoff**: Every state write (`done`, `_delivery` progress, `pending`, `failed`) uses `updateMany` conditioned on `{ id, status: 'processing', lockedAt: row.lockedAt }` and logs a warning if `count === 0`. Email failures sanitize `last_error` (max 500 chars) and schedule `BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000]` (1m, 5m, 30m, 2h, 12h), marking `status = 'failed'` on attempt 5.

## 6. Sequence diagrams

### 6.1 Main flow: `bill.issued` live bell + email + Web Push

```mermaid
sequenceDiagram
  autonumber
  participant L as Landlord Browser
  participant API as Express API (BillingService)
  participant DB as PostgreSQL (outbox & notifications)
  participant W as Worker (runDeliverOutbox)
  participant SMTP as SMTP (Resend / Mailpit)
  participant Push as Web Push (VAPID)
  participant R as Redis (Socket.io Emitter)
  participant T as Tenant Browser (RealtimeProvider)

  L->>API: POST /api/bills/:id/issue (csrf + requireUser + requireMembership + requireRole)
  API->>DB: BEGIN $tx -> UPDATE bills SET status = 'issued'
  API->>DB: tx.outboxMessage.createMany({ type: 'bill.issued', payload })
  API->>DB: COMMIT
  API-->>L: 200 OK (Issued Bill DTO)

  Note over W,DB: Every 15s (withJobLock 'deliverOutbox', 30s TTL)
  W->>DB: Recover stale locks (+attempts), claim LIMIT 50 FOR UPDATE SKIP LOCKED
  W->>W: resolveDeliveryPlan() -> org-scoped findFirst & resolvePreferences()
  W->>DB: BEGIN $tx -> CAS update outbox._delivery & INSERT INTO notifications -> COMMIT
  W->>R: emitter.to('user:' + tenantId).emit('notification:new', ...)
  W->>R: emitter.to('org:' + orgId).emit('bill:updated', { billId, status })

  opt emailEnabled (resumable per recipient)
    W->>W: renderOutboxEmail('bill.issued', payload, APP_URL)
    W->>SMTP: emailSender.sendMail(...) (20s timeouts)
    W->>DB: CAS update outbox._delivery.emailKeys
  end

  opt pushEnabled (best-effort per subscription)
    W->>DB: SELECT push_subscriptions WHERE user_id = tenantUserId
    W->>Push: pushSender.sendNotification(sub, JSON payload, { timeout: 10000 })
    W->>DB: UPDATE push_subscriptions SET last_success_at = now()
  end

  W->>DB: CAS UPDATE outbox SET status = 'done', locked_at = NULL
  R-->>T: WebSocket frames (authenticated via bm_at cookie)
  T->>T: queryClient.invalidateQueries(keys.notifications(), keys.unreadNotificationCount(), ['bills'], keys.dues())
  T->>API: GET /api/notifications/unread-count
  API-->>T: { data: { count: 1 } } -> NotificationBell badge updates live
```

### 6.2 Failure path: HTTP 410 / 500 push best-effort vs. partial-email retry

```mermaid
sequenceDiagram
  autonumber
  participant W as Worker (runDeliverOutbox)
  participant DB as PostgreSQL
  participant Push as Push Service
  participant SMTP as SMTP Server

  W->>DB: Claim pending row (attempts = N, locked_at = L)
  W->>DB: CAS _delivery + INSERT notifications (written once, independent of push/email)
  alt Push endpoint expired (HTTP 404 or 410)
    W->>Push: pushSender.sendNotification(sub, payload, { timeout: 10s })
    Push-->>W: 410 Gone
    W->>DB: DELETE FROM push_subscriptions WHERE id = sub.id
    W->>DB: CAS UPDATE outbox SET status = 'done' WHERE id = id AND locked_at = L
  else Push endpoint fails with 5xx
    W->>Push: pushSender.sendNotification(sub, payload, { timeout: 10s })
    Push-->>W: 500 Internal Server Error
    Note over W,DB: Log { subscriptionId, statusCode } (no endpoint/keys) and continue
    W->>DB: CAS UPDATE outbox SET status = 'done' WHERE id = id AND locked_at = L
  else Email SMTP fails for one recipient
    W->>SMTP: Tenant A succeeds -> CAS save emailKeys=[A]
    W->>SMTP: Tenant B fails -> sanitizeOutboxError(err)
    alt attempts + 1 < 5
      W->>DB: CAS UPDATE outbox SET status='pending', attempts=N+1, next_attempt_at=now + BACKOFF_MS[N], locked_at=NULL
    else attempts + 1 >= 5 (MAX_OUTBOX_ATTEMPTS)
      W->>DB: CAS UPDATE outbox SET status='failed', attempts=5, locked_at=NULL, last_error=...
      Note over DB: Surfaced in admin_health SQL view
    end
  end
```

## 7. Code walk

### Shared contracts & preference defaults

- [`packages/shared/src/notifications.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/notifications.ts): Defines all 17 `NOTIFICATION_TYPES`, the 5 `LOCKED_NOTIFICATION_TYPES` (`user.verify_email`, `user.password_reset`, `user.security_alert`, `invite.sent`, `org.suspended`), `DEFAULT_NOTIFICATION_PREFERENCES`, `isLockedNotificationType`, and `resolvePreferences(overrides)`.
- [`packages/shared/src/api/notifications.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/notifications.ts): Zod request/response schemas and DTOs for listing notifications (cursor pagination), unread count, mark read / read all, preference updates, and push subscription registration/removal.

### Express API & Socket.io

- [`apps/api/src/app.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts): Applies `requestId`, HTTP logger, `helmet`, JSON body parser, `cookieParser`, `createCsrfMiddleware`, and mounts `/api/notifications`, `/api/notification-preferences`, and `/api/push`.
- [`apps/api/src/modules/notifications/notifications.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.routes.ts): Builds `notificationsRouter`, `preferencesRouter`, and `pushRouter`, each guarded by `rateLimiters.generalLimiter`, `createRequireUser`, and `validate(...)`.
- [`apps/api/src/modules/notifications/notifications.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.controller.ts): Thin Express 5 handlers delegating to `NotificationsService` and reading `req.user!.id` and `req.headers['user-agent']`.
- [`apps/api/src/modules/notifications/notifications.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.service.ts): User-scoped RLS queries (`listNotifications` with `(createdAt desc, id desc)` cursor pagination, `getUnreadCount`, idempotent `markRead`, `markAllRead`), `getPreferences` / `updatePreferences` (rejecting `enabled: false` on locked types), `upsertPushSubscription` (SSRF host/port/IP allowlist in `staging`/`prod` and `409 CONFLICT` key-check on cross-user endpoint reassignment), and `deletePushSubscription`.
- [`apps/api/src/modules/health/health.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/health/health.controller.ts): `GET /api/public-config` exposes `vapidPublicKey` to the frontend without hardcoding keys in the bundle.
- [`apps/api/src/realtime/io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) & [`apps/api/src/realtime/emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts): `attachRealtime` mounts Socket.io with `@socket.io/redis-adapter`, authenticates handshakes from `bm_at` (`verifyAccessToken` + mandatory `prisma.session` check), auto-joins `user:<id>`, `family:<id>`, and active staff `org:<id>` rooms, authorizes `room:join` (`building:<id>`, `request:<id>`), and exposes `emitSessionRevoked`, `leaveOrgRoom`, and `updateCaretakerBuildingRooms`.
- [`apps/api/src/config/mailer.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/mailer.ts): `deliverOutboxNow` sends auth/test emails synchronously only when `APP_ENV === 'test'`; in all other environments the worker handles delivery.

### Background worker & email templates

- [`apps/worker/src/jobs/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/index.ts) & [`apps/worker/src/boot.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/boot.ts): Registers all 7 jobs in `node-cron` with `timezone: 'Asia/Dhaka'`, including `deliverOutboxJob` (`*/15 * * * * *`), `issueRemindersJob` (`0 9 * * *`), and `applyLateFeesJob` (`20 0 * * *`).
- [`apps/worker/src/jobs/deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): `runDeliverOutbox` recovers stale locks (`attempts + 1`), claims batches via `FOR UPDATE SKIP LOCKED`, enforces org-scoped lookups (`findFirst`) and active org memberships, persists `notifications` atomically with CAS progress, sends resumable React Email with 20s timeouts (`formatMoney` from `@bm/shared` for whole-taka notification text, `payload.reason` on `user.security_alert`), sends best-effort VAPID Web Push with 10s timeout (404/410 cleanup), emits Socket.io events via `@socket.io/redis-emitter`, and applies CAS 5-attempt exponential backoff.
- [`apps/worker/src/jobs/issueReminders.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts): `runIssueReminders` evaluates unpaid issued/partially-paid bills in active orgs for `-3` (`before`), `0` (`due`), `+1` (`overdue1`), and `+7` (`overdue7`) Dhaka calendar day offsets, deduplicated by Redis (`reminder:sent:<billId>:<kind>`) and `INSERT INTO outbox ... ON CONFLICT ((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey' DO NOTHING` backed by the `outbox_reminder_dedupe` index.
- [`apps/worker/src/jobs/applyLateFees.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/applyLateFees.ts): Adds `late_fee` lines after `dueDate + graceDays` and enqueues `bill.late_fee` into `outbox` inside the same transaction.
- [`apps/worker/src/emails/render.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/emails/render.ts): `renderOutboxEmail` maps all 17 `NOTIFICATION_TYPES` to React Email components (`@react-email/render` HTML + `toPlainText` fallback) with BasaManager branding (`#0b5a61`, `#f5f3ee`, `#17201e`).

### Frontend PWA

- [`apps/web/src/lib/socket.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/socket.ts): `connectSocket` dynamically imports `socket.io-client` only after sign-in so public routes pay 0 bytes.
- [`apps/web/src/app/RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx) & [`apps/web/src/app/auth/AuthContext.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/auth/AuthContext.tsx): Connects Socket.io when `status === 'signedIn'`, runs single-flight token refresh + capped backoff reconnect on auth `connect_error` (stopping if refresh fails), invalidates TanStack Query keys on socket events, signs out on `session:revoked`, displays a reconnecting pill, and unsubscribes Web Push (`DELETE /api/push/subscriptions`) cleanly during `signOut`.
- [`apps/web/src/lib/api/notifications.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/notifications.ts): Query and optimistic mutation hooks (`useNotifications`, `useUnreadNotificationCount`, `useMarkNotificationRead`, `useMarkAllNotificationsRead`, `useNotificationPreferences`, `useUpdateNotificationPreferences`, `useSubscribePush`, `useUnsubscribePush`).
- [`apps/web/src/components/ui/NotificationBell.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/NotificationBell.tsx) & [`apps/web/src/pages/shared/NotificationsPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/NotificationsPage.tsx): Unread badge (`99+` cap), 5-item popover, full cursor-paginated feed with "Load more", and optimistic read state.
- [`apps/web/src/pages/shared/AccountPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/AccountPage.tsx): `#notifications` matrix (`pref-grid` desktop table, grouped mobile rows, locked padlock indicator) and per-device push toggle.
- [`apps/web/src/lib/push.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/push.ts), [`apps/web/src/pages/tenant/HomePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx), and [`apps/web/src/sw.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.ts): Browser capability & iOS standalone detection, VAPID subscription lifecycle, tenant home opt-in card (dismissed via `localStorage`), and Service Worker `push` / `notificationclick` handlers guarded by `sanitizeSameOriginPath`.

## 8. Where the data lives

| Data Item                | Store    | Columns / Keys                                                                                                      | Access / Permissions                                                                           | Retention                                       |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Outbox Delivery Queue    | Postgres | `outbox` (`id`, `org_id`, `type`, `payload`, `status`, `attempts`, `next_attempt_at`, `locked_at`, `last_error`)    | `bm_app`: `INSERT` only via `app_insert` policy (`createMany`). `bm_worker`: full `BYPASSRLS`. | Done/failed rows cleaned by retention job       |
| In-App Notifications     | Postgres | `notifications` (`id`, `org_id`, `user_id`, `type`, `title`, `body`, `link`, `read_at`, `created_at`)               | RLS `own_rows` (`user_id = app.user_id`). Only the owning user reads or marks read.            | Until account deletion                          |
| Notification Preferences | Postgres | `notification_preferences` (`user_id`, `type`, `channel`, `enabled`)                                                | No RLS; accessed only for `req.user.id` in `NotificationsService` and by `bm_worker`.          | `ON DELETE CASCADE` when `users` row deleted    |
| Push Subscriptions       | Postgres | `push_subscriptions` (`id`, `user_id`, `endpoint`, `p256dh`, `auth`, `user_agent`, `last_success_at`)               | No RLS; user-owned delete check (`where: { endpoint, userId }`); read/cleaned by `bm_worker`.  | Cascade on user delete; auto-deleted on 404/410 |
| Job Run History          | Postgres | `job_runs` (`id`, `job`, `started_at`, `finished_at`, `status`, `details`)                                          | No RLS; written by worker (`issueReminders`, `applyLateFees`), read via `admin_health` view.   | Retention job                                   |
| Job Locks & Dedupe       | Redis    | `lock:job:deliverOutbox` (30s TTL), `lock:job:issueReminders` (120s TTL), `reminder:sent:<billId>:<kind>` (30d TTL) | Worker instances only (`SET ... NX`).                                                          | Ephemeral (TTL)                                 |
| Socket.io Pub/Sub        | Redis    | `@socket.io/redis-adapter` & `@socket.io/redis-emitter` channels                                                    | API server & worker emitter.                                                                   | Transient frames                                |
| Push Opt-in Dismissal    | Browser  | `localStorage` key `bm:push-optin-dismissed` (`'1'`)                                                                | Browser origin only (tenant HomePage).                                                         | Until browser storage cleared                   |

## 9. Data lifecycle

1. **Enqueue**: Domain services (`auth.service.ts`, `billing.service.ts`, `leases.service.ts`, `orgs.service.ts`, `payments.service.ts`) and cron jobs (`applyLateFees.ts`, `issueReminders.ts`) insert `outbox` rows using `createMany` inside their transaction. If the transaction rolls back, no outbox row is written.
2. **Delivery & In-App Creation**: `runDeliverOutbox` claims pending rows (`status = 'processing'`), persists in-app `notifications` rows atomically with the `_delivery` progress checkpoint before external channel sends, emits Socket.io events, delivers resumable per-recipient emails, delivers Web Push best-effort, and marks `outbox.status = 'done'` via compare-and-set (`locked_at` match).
3. **Read / Mark Read**: `POST /api/notifications/:id/read` sets `read_at = clock.now()` only if `read_at` is still `null` (preserving the original read timestamp on repeat clicks). `POST /api/notifications/read-all` updates all rows where `user_id = req.user.id AND read_at IS NULL`.
4. **Preference Override Storage**: Missing rows in `notification_preferences` mean "use shared default" (`DEFAULT_NOTIFICATION_PREFERENCES`). Toggling a switch upserts `(user_id, type, channel)`.
5. **Subscription Refresh & Cleanup**: Re-subscribing on the same browser endpoint upserts `push_subscriptions` when the user matches or (across users) when posted `p256dh`/`auth` keys match stored keys (otherwise `409 CONFLICT`). `AuthContext` `signOut` best-effort unsubscribes Web Push and calls `DELETE /api/push/subscriptions` before `/api/auth/logout`. Dead endpoints returning HTTP 404 or 410 are automatically deleted by the worker.
6. **Account Deletion (V15)**: the user row is anonymised, not removed, so the cascade does not fire. `UsersService.deleteAccount` deletes the user's `notification_preferences` and `push_subscriptions` explicitly (and sessions, OAuth links and auth tokens). Their in-app `notifications` rows stay in the table but nobody can read them any more (`own_rows`). **Retention (V15):** the retention job deletes `outbox` rows with `status = 'done'` after 30 days; `pending`, `processing` and `failed` rows are never deleted. See [Data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md).

## 10. Edge cases & failure modes

| Case                                    | What happens                                                                                                                                                                                                                              | Where it's handled                                                                                                                                                                                                                                                                                                                                                           | Test proving it                                                                                                                                                                                                                                       |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain transaction rolls back           | Both domain changes and `outbox` / `notifications` inserts roll back atomically                                                                                                                                                           | `db.$tx` in domain services & [`notifications.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/notifications.int.test.ts)                                                                                                                                                                                                         | [`notifications.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/notifications.int.test.ts) ("rolls back both notification and outbox rows")                                                               |
| Two workers tick simultaneously         | Redis `withJobLock` (`lock:job:deliverOutbox`) and Postgres `FOR UPDATE SKIP LOCKED` prevent double claiming                                                                                                                              | [`jobLock.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/lib/jobLock.ts), [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts)                                                                                                                                                              | [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) (`FOR UPDATE SKIP LOCKED`) & [`jobLock.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/lib/jobLock.test.ts) |
| Worker crashes mid-batch                | `processing` rows with `locked_at < now - 5 minutes` increment `attempts` (marking `failed` at 5 tries) and reset remaining rows to `pending`; CAS writes (`locked_at` match) block stale workers from overwriting                        | [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) (`STALE_LOCK_MS`, `lockWhere`)                                                                                                                                                                                                                                 | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts)    |
| Push 404/410 or 5xx error for 1 tenant  | 404/410 deletes subscription; 5xx logs `{ subscriptionId, statusCode }` without endpoint/keys and continues; neither fails the row or duplicates emails/in-app rows for others                                                            | [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) (`getHttpStatusCode`, `_delivery`)                                                                                                                                                                                                                             | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts)    |
| Partial email SMTP failure              | In-app rows commit once first; delivered recipients saved in `_delivery.emailKeys`; retries re-send only failed recipients (`BACKOFF_MS` up to 5 attempts -> `failed`)                                                                    | [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) (`BACKOFF_MS`, `sanitizeOutboxError`)                                                                                                                                                                                                                          | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts)    |
| Duplicate reminder job or Redis flush   | `issueReminders` checks Redis `reminder:sent:<billId>:<kind>` (`NX EX 30d`) AND inserts with `ON CONFLICT DO NOTHING` against unique index `outbox_reminder_dedupe` (`payload->>'dedupeKey'`)                                             | [`issueReminders.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts), [`20261204000100_outbox_reminder_dedupe`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261204000100_outbox_reminder_dedupe/migration.sql)                                                                                 | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`issueReminders.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.test.ts)  |
| Legacy pre-V11 auth & stale outbox rows | Migrations `20261204000000_outbox_mark_legacy_auth_done` and `20261204000200_outbox_settle_stale_legacy` settle pending auth rows and >24h backlog rows as `done` at deploy time; `deliverOutboxNow` also marks its sent test rows `done` | [`20261204000000_outbox_mark_legacy_auth_done`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261204000000_outbox_mark_legacy_auth_done/migration.sql), [`20261204000200_outbox_settle_stale_legacy`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261204000200_outbox_settle_stale_legacy/migration.sql) | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`mailer.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/mailer.test.ts)                   |
| Suspended organisation                  | `issueReminders`, `applyLateFees`, and `deliverOutbox` skip suspended orgs (except `org.suspended` itself)                                                                                                                                | [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts), [`issueReminders.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts)                                                                                                                                               | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts)    |
| Attempt to disable locked notification  | Rejects `enabled: false` on `LOCKED_NOTIFICATION_TYPES` with 400 `VALIDATION_FAILED`                                                                                                                                                      | [`notifications.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.service.ts) (`updatePreferences`)                                                                                                                                                                                                            | [`notifications.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/notifications.int.test.ts) ("rejecting locked disables")                                                                                  |
| Cursor pagination timestamp tie         | Orders by `(createdAt desc, id desc)` and filters `(createdAt < c.createdAt) OR (createdAt = c.createdAt AND id < c.id)`                                                                                                                  | [`notifications.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.service.ts) (`listNotifications`)                                                                                                                                                                                                            | [`notifications.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/notifications.int.test.ts) ("paginates deterministically across ties")                                                                    |
| Caretaker building scoping on claims    | `payment.claim_submitted` targets org landlords + caretakers assigned to that building (never unassigned caretakers)                                                                                                                      | [`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) (`resolveStaffForBuilding`)                                                                                                                                                                                                                                    | [`outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts) & [`deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts)    |

## 11. Security

1. **User-Only RLS (`own_rows`)**: `notifications` uses `user_id = app.user_id` rather than `org_isolation`, so members of the same organisation can never read each other's notifications (`404 NOT_FOUND` on cross-user `markRead`).
2. **Restricted `outbox` Grants**: `bm_app` only has `INSERT` permission on `outbox` (revoked `SELECT`, `UPDATE`, `DELETE` in migration `20261108000300_constraints_grants_views`), preventing compromised API queries from reading other organisations' payloads or auth tokens.
3. **Socket.io Handshake & Room Checks**: [`io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) authenticates using the `httpOnly` `bm_at` cookie, unconditionally verifies the database `session` is not revoked, joins `user:<id>`, `family:<id>`, and active staff `org:<id>` rooms (`leaveOrgRoom` on caretaker removal), and checks org/building/lease membership (`canJoinRoom`) before allowing `room:join`. Token-reuse revocations isolate to `onlyFamilyId`.
4. **Push Endpoint SSRF Guard & Takeover Protection**: [`notifications.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notifications/notifications.service.ts) restricts `staging`/`prod` subscriptions to `https:` port 443 on known push hosts (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`, `*.push.apple.com`) while rejecting IP literals and credentials (`VALIDATION_FAILED`), rejects cross-user endpoint reassignment unless `p256dh`/`auth` keys match (`409 CONFLICT`), and scopes `deletePushSubscription` by both `endpoint` and `userId` (`AuthContext` best-effort unsubscribes and calls `DELETE /api/push/subscriptions` on sign-out).
5. **Safe Click Navigation, Org-Scoped Worker Lookups & Secret Redaction**: [`sw.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.ts) (`sanitizeSameOriginPath`) and [`NotificationBell.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/NotificationBell.tsx) block protocol-relative `//`, `/\`, backslashes, and off-origin URLs; `deliverOutbox.ts` scopes all `bm_worker` queries by `orgId` + active membership (`findFirst`); and push/worker logs strip endpoints, keys, and tokens (`sanitizeOutboxError`).

## 12. Concepts used

- [Real-time with Socket.io](../concepts/realtime-socketio.md) — **new to you**: cookie handshake auth, room authorization, and the Redis adapter/emitter.
- [Notification pipeline (outbox)](../concepts/notification-pipeline-outbox.md) — **new to you**: `createMany`, `FOR UPDATE SKIP LOCKED`, and 5-attempt backoff.
- [Web Push from zero](../concepts/web-push-from-zero.md) — **new to you**: Service Workers, VAPID keys, device subscriptions, and why iOS requires an installed PWA.
- [Background jobs & cron](../concepts/background-jobs.md): Redis locks (`withJobLock`) and `Asia/Dhaka` schedules.
- [Multi-tenancy & Postgres row-level security](../concepts/multi-tenancy-and-rls.md): `own_rows` on `notifications` and `INSERT`-only `outbox`.

## 13. Tests

- **Shared unit tests**: [`packages/shared/src/notifications.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/notifications.test.ts) (4 tests covering preference defaults, locked types, override merging, and Zod schemas).
- **Worker unit tests**:
  - [`apps/worker/src/jobs/deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts) & [`deliverOutbox.timeouts.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.timeouts.test.ts): Covers 6-field cron, channel delivery (`formatMoney` whole-taka copy, `payload.reason` alerts), preferences, 410 cleanup, push 500 best-effort isolation across 2 tenants, partial email SMTP failure & retry resume, CAS lock loss & stale-lock attempt counting, SMTP (20s) + push (10s) timeouts, suspended orgs, cross-org lookup & membership scoping, exponential backoff, secret redaction, and caretaker routing.
  - [`apps/worker/src/jobs/issueReminders.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.test.ts): Covers offsets `-3`, `0`, `+1`, `+7`, Redis dedupe, and PostgreSQL `ON CONFLICT DO NOTHING` on `payload->>'dedupeKey'`.
  - [`apps/worker/src/emails/render.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/emails/render.test.ts): Covers rendering all 17 `NOTIFICATION_TYPES`, HTML/plain-text fallback, and BDT formatting.
- **Web unit tests**:
  - [`apps/web/src/lib/push.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/push.test.ts), [`apps/web/src/app/auth/AuthContext.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/auth/AuthContext.test.tsx), [`apps/web/src/app/RealtimeProvider.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.test.tsx), & [`apps/web/src/sw.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/sw.test.ts): Push capability/unsubscribe, sign-out push cleanup, Socket auth refresh + backoff reconnect, and Service Worker `sanitizeSameOriginPath` (`//`, `/\`, backslashes).
  - [`apps/web/src/components/ui/NotificationBell.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/ui/NotificationBell.test.tsx), [`NotificationsPage.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/NotificationsPage.test.tsx), & [`AccountPage.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/AccountPage.test.tsx): Unread badge (`99+`), popover/navigation, cursor pagination, preferences matrix, and device push toggles.
- **API & Worker integration tests** (against real Postgres, Redis, and Mailpit):
  - [`apps/api/src/realtime/io.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.test.ts) & [`apps/api/src/realtime/emit.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.test.ts): Mandatory session check, `org:<id>` staff auto-join, `leaveOrgRoom`, `onlyFamilyId` revocation, and authorized `room:join`.
  - [`apps/api/test/notifications/notifications.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/notifications.int.test.ts): 401 auth, `own_rows` RLS isolation, tie-breaking cursor pagination, fixed SQL query count, preferences, SSRF validation, push takeover key check (`409`), delete ownership, and rollback atomicity.
  - [`apps/api/test/notifications/outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts): End-to-end delivery, 2-tenant push 500 isolation, partial email retry resume, stale-lock attempt increment + CAS loss, cross-org ID isolation, `outbox_reminder_dedupe` index uniqueness, 410 cleanup, 5-attempt backoff, caretaker scoping, and suspended orgs.
  - [`apps/api/test/auth/realtime.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/auth/realtime.int.test.ts): `bm_at` handshake auth, family-isolated reuse revocation, `org:<id>` connect join, and caretaker removal socket cleanup.
- **E2E tests**: [`tests/e2e/notifications.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/notifications.spec.ts) (two live browser contexts: tenant watches bell while landlord issues bill, worker runs, bell updates live without reload, Mailpit receives email, preference change persists across reload).

```bash
pnpm --filter @bm/shared test
pnpm --filter @bm/worker test
pnpm --filter @bm/web test
pnpm test:int apps/api/test/notifications/
pnpm test:e2e tests/e2e/notifications.spec.ts
```

## 14. Try it yourself

1. **Start the local environment**:
   ```bash
   pnpm dev
   ```
2. **Watch live Socket.io delivery**:
   - Open two browser windows: sign in as a **tenant** in an incognito window at `http://localhost:5173/t`, and as their **landlord** in your main window at `http://localhost:5173/l/billing`.
   - Issue a ready draft bill in the landlord window.
   - Wait up to 15 seconds for `deliverOutboxJob` to run (no refresh needed). Watch the tenant's top-bar bell badge increment live, then open Mailpit (`http://localhost:8025`) to inspect the rendered HTML and plain-text email.
3. **Toggle preferences & Web Push**:
   - In the tenant window, click the bell → **View all** → click the notification to jump to `/t/bills/:id` and mark it read.
   - Visit `/account#notifications`, switch off **Bill issued → Email**, and reload to verify persistence. Notice locked rows like **Password reset** cannot be disabled.
4. **Break it exercise**:
   - In `apps/api/src/modules/notifications/notifications.service.ts`, temporarily remove the `isLockedNotificationType(item.type)` check in `updatePreferences`.
   - Run `pnpm test:int apps/api/test/notifications/notifications.int.test.ts`.
   - Observe that `"returns shared defaults and persists non-locked updates while rejecting locked disables"` immediately fails because users could otherwise silence critical security alerts (`user.security_alert`, `user.password_reset`). Revert the change.

## 15. Self-check

<details>
<summary>1. Why does the API insert into <code>outbox</code> with <code>tx.outboxMessage.createMany</code> instead of <code>create</code>?</summary>
Because <code>bm_app</code> only has the <code>INSERT</code> privilege on <code>outbox</code> (no <code>SELECT</code>, <code>UPDATE</code>, or <code>DELETE</code>). Prisma's <code>create()</code> generates <code>INSERT ... RETURNING *</code>, which requires <code>SELECT</code> permission and fails with Postgres error <code>42501</code>. <code>createMany()</code> issues a plain <code>INSERT</code> without <code>RETURNING</code>.
</details>

<details>
<summary>2. What happens if a bill issuance transaction fails right after inserting the outbox message?</summary>
Both the bill status update and the <code>outbox</code> insert run inside the same <code>db.$tx(...)</code> database transaction. When the transaction rolls back, the <code>outbox</code> row is rolled back too, so no phantom email, push, or in-app notification is ever sent.
</details>

<details>
<summary>3. Why does <code>notifications</code> use an <code>own_rows</code> RLS policy instead of <code>org_isolation</code>?</summary>
Notifications belong to an individual user, not an entire organisation (and platform messages like <code>user.security_alert</code> can have <code>org_id = NULL</code>). Because permissive RLS policies in Postgres are OR-ed together, adding <code>org_isolation</code> would let every user in an organisation read everyone else's notifications.
</details>

<details>
<summary>4. What happens if a worker crashes midway through delivering a batch of 50 outbox rows?</summary>
Each claimed row stays in <code>status = 'processing'</code> with <code>locked_at</code> set (truncated to milliseconds). On a later tick (once <code>locked_at</code> is more than 5 minutes old), <code>runDeliverOutbox</code> increments <code>attempts</code> and marks rows at <code>&gt;= 5</code> tries as <code>'failed'</code>, resetting the rest to <code>'pending'</code>. Meanwhile, all progress/done/retry writes use compare-and-set <code>updateMany</code> conditioned on <code>{ id, status: 'processing', lockedAt: row.lockedAt }</code> so a slow worker losing its lock cannot overwrite another worker's state.
</details>

<details>
<summary>5. What happens when a push service returns HTTP 404, 410, or 500 for one of a user's devices?</summary>
HTTP 404/410 deletes the expired <code>push_subscriptions</code> row immediately; any other push failure (such as 500) logs only <code>{ subscriptionId, statusCode }</code> (never endpoint URLs or keys) and continues best-effort. Because in-app <code>notifications</code> are committed first atomically and email progress is tracked per recipient in <code>_delivery.emailKeys</code>, one recipient's push failure never blocks in-app rows or re-sends anyone else's email.
</details>

<details>
<summary>6. How does <code>issueReminders</code> avoid sending duplicate reminders if it runs twice in one day or if Redis restarts?</summary>
It uses two layers of deduplication: first an atomic Redis <code>SET reminder:sent:&lt;billId&gt;:&lt;kind&gt; 1 EX 2592000 NX</code> check (30-day TTL), and second a direct PostgreSQL insert <code>ON CONFLICT ((payload-&gt;&gt;'dedupeKey')) WHERE payload ? 'dedupeKey' DO NOTHING</code> enforced by the partial unique index <code>outbox_reminder_dedupe</code>.
</details>

<details>
<summary>7. Why don't pre-V11 auth outbox rows get re-sent when deploying the V11 worker?</summary>
Prior to task V11, auth services sent verification, reset, security alert, and invite emails synchronously in-process while still inserting rows in <code>outbox</code>. Migration <code>20261204000000_outbox_mark_legacy_auth_done</code> runs at deploy time to mark any pre-existing pending auth rows as <code>done</code>, avoiding any hardcoded cut-over date in worker code.
</details>

<details>
<summary>8. How do open browser tabs receive <code>notification:new</code> events emitted by the worker process?</summary>
The worker process has no direct WebSocket connections of its own. Instead, it uses <code>@socket.io/redis-emitter</code> to publish events into Redis; the API server's Socket.io instance subscribes via <code>@socket.io/redis-adapter</code> and forwards the event to matching connected sockets in room <code>user:&lt;id&gt;</code>.
</details>
