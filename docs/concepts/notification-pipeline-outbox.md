# Notification pipeline (outbox)

> How BasaManager guarantees atomic, retryable delivery across email, Web Push, in-app notifications, and Socket.io using a PostgreSQL outbox table.

## What problem it solves

A naive notification implementation calls `sendMail()` or `webpush.sendNotification()` straight inside an Express route handler right after saving a bill or payment. That breaks in two opposite ways:

1. **Commit succeeds, notification fails**: The database commits `bill.status = 'issued'`, then the SMTP server times out. The HTTP request throws a 500 or swallows the error, and the tenant never hears they owe rent.
2. **Notification sends, transaction rolls back**: If you send email _before_ `COMMIT` and a later constraint fails (say a database conflict), the tenant gets a "Bill issued" email for a bill that does not exist.
3. **Slow HTTP responses**: Rendering React Email templates and waiting on external SMTP + push endpoints adds hundreds of milliseconds to user clicks.

The **transactional outbox pattern** solves all three: the API writes a row into an `outbox` table inside the **same database transaction** as the business mutation. A separate worker polls and delivers those rows asynchronously with retries and backoff.

## How it works here

1. **Atomic Enqueue (`createMany`)**:
   Every domain service (`billing.service.ts`, `payments.service.ts`, `auth.service.ts`, `leases.service.ts`, `orgs.service.ts`) and cron job (`applyLateFees.ts`, `issueReminders.ts`) inserts outbox messages via `tx.outboxMessage.createMany({ data: [...] })` inside the same `db.$tx` transaction as the domain change.
   - Because `bm_app` only has `INSERT` permission on `outbox` (migration `20261108000300_constraints_grants_views`), `createMany` is mandatory (it avoids `INSERT ... RETURNING *`).
   - In `APP_ENV === 'test'`, `deliverOutboxNow` in [`apps/api/src/config/mailer.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/mailer.ts) still dispatches synchronous test mail for auth/legacy flows; in `dev`, `staging`, and `prod`, only the worker delivers.
2. **Safe Batch Claim (`FOR UPDATE SKIP LOCKED`)**:
   Every 15 seconds (`*/15 * * * * *`), [`deliverOutboxJob`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) acquires a 30-second Redis lock (`withJobLock`) and runs `runDeliverOutbox`:
   - First recovers stale locks (`status = 'processing' AND locked_at < now - 5 minutes`), incrementing `attempts` and marking rows at `>= 5` attempts as `failed` while returning remaining rows to `pending` so stuck jobs cannot loop forever.
   - Claims up to 50 due rows (`status = 'pending' AND type <> 'pdf.render' AND next_attempt_at <= now`, ordered by `created_at ASC`) using `FOR UPDATE SKIP LOCKED`, atomically flipping them to `processing` with `locked_at = date_trunc('milliseconds', now())`.
3. **Org Scoping, Guards & Preference Fan-Out**:
   - Pre-V11 pending auth rows were marked `done` at deploy time by migration `20261204000000_outbox_mark_legacy_auth_done`, and stale pre-V11 backlog rows older than 24 hours were settled by `20261204000200_outbox_settle_stale_legacy` (no hardcoded cutover date remains in worker code).
   - Skips all events for `suspended` organisations except `org.suspended`.
   - `resolveDeliveryPlan` queries fresh database state using org-scoped `findFirst({ where: { id, orgId: effectiveOrgId } })` lookups and filters explicit `recipientUserIds` by active membership in `effectiveOrgId` (skipping mismatches cleanly as `done` with a warning) to build recipient targets, whole-taka copy via `@bm/shared` `formatMoney`, `payload.reason` copy on security alerts, and role-specific links (`/l/payments`, `/c/payments`, `/t/bills/:id`).
   - For each recipient, `resolvePreferences` ([`packages/shared/src/notifications.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/notifications.ts)) merges `notification_preferences` overrides onto `DEFAULT_NOTIFICATION_PREFERENCES` while forcing `LOCKED_NOTIFICATION_TYPES` on.
4. **Per-Recipient, Per-Channel Delivery, CAS Persistence & Backoff**:
   - **Per-row lock refresh**: At the start of each row, CAS-refreshes `locked_at` conditioned on `{ id, status: 'processing', lockedAt }` and uses that refreshed value as the row's lock token across subsequent writes.
   - **In-app & best-effort Socket.io first**: Inserts all pending `inApp` rows into `notifications` and records `payload._delivery` (`inAppUserIds`, `socketEmitted`) in one PostgreSQL transaction conditioned via compare-and-set (`where: { id, status: 'processing', lockedAt: row.lockedAt }`), then emits `notification:new` and domain socket events (`org:<id>`, `user:<id>`, `building:<id>`) over `@socket.io/redis-emitter` inside a guarded `try/catch` with `.catch(...)` on `redis.publish` so emit errors never crash the worker or fail/retry the row.
   - **Resumable Email (20s timeouts)**: Configures `nodemailer` with 20-second `connectionTimeout`, `greetingTimeout`, and `socketTimeout`. Sends per recipient, checkpointing each delivered recipient in `_delivery.emailKeys` via CAS `updateMany` so retries only re-send recipients whose email failed.
   - **Best-Effort Web Push (10s timeout)**: Passes `{ timeout: 10_000 }` to `webpush.sendNotification`. Deletes expired endpoints on HTTP `404`/`410`, logs `{ subscriptionId, statusCode }` (never endpoint URLs or keys) on other failures, and continues without failing or retrying the outbox row.
   - **CAS Finalization & Retry**: Only email errors fail the attempt. Success marks `status = 'done'` via CAS; errors sanitize `last_error` via `sanitizeOutboxError` and update `pending`/`failed` (`BACKOFF_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000]`, max 5 attempts) via CAS, logging and aborting cleanly if `count === 0` (`OutboxLockLostError`).

## Diagram

![Notification Pipeline, level 1: Outbox to Channels](../diagrams/notifications/l1-notifications.svg)

See also [Outbox Delivery, level 2](../diagrams/notifications/l2-outbox-delivery.svg) for the step-by-step guards, 404/410 push cleanup, and backoff transitions.

## Gotchas

1. **Always use `createMany` from `bm_app`, never `create`**:
   `bm_app` has `SELECT` revoked on `outbox`. Calling `tx.outboxMessage.create(...)` generates `RETURNING *` and fails immediately with Postgres permission error `42501`.
2. **In-app notifications & per-recipient progress commit before/independently of SMTP failures**:
   If one recipient's push endpoint returns HTTP 500 or the second recipient's SMTP fails temporarily, in-app notifications are already committed once (never starved) and succeeded email recipients recorded in `payload._delivery.emailKeys` are skipped on retry, preventing spam and duplicate bell items.
3. **`pdf.render` shares the `outbox` table**:
   Receipt PDF rendering uses `type = 'pdf.render'` handled by [`apps/worker/src/jobs/renderReceipts.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/renderReceipts.ts). `runDeliverOutbox` explicitly filters `AND type <> 'pdf.render'` so the two worker jobs never fight over each other's rows.
4. **Payload secrets in error logs & push errors**:
   Never log raw error messages to `outbox.last_error` or push warnings, because `SMTP_URL` or push subscription endpoints/auth tokens inside exception strings can leak credentials. Route outbox errors through `sanitizeOutboxError` and log only `{ subscriptionId, statusCode }` on push errors.
5. **Deduplicating reminders via partial unique index**:
   [`issueReminders.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts) inserts with `ON CONFLICT ((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey' DO NOTHING` backed by `outbox_reminder_dedupe` (migration `20261204000100_outbox_reminder_dedupe`) rather than scanning `outbox` before inserting.

## Where in code

- [`apps/api/prisma/schema.prisma`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/schema.prisma) (`OutboxMessage`, `Notification`, `NotificationPreference`, `PushSubscription`) & [`20261108000300_constraints_grants_views/migration.sql`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000300_constraints_grants_views/migration.sql).
- [`packages/shared/src/notifications.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/notifications.ts): `NOTIFICATION_TYPES`, `LOCKED_NOTIFICATION_TYPES`, `DEFAULT_NOTIFICATION_PREFERENCES`, `resolvePreferences`.
- [`apps/worker/src/jobs/deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): `runDeliverOutbox`, `resolveDeliveryPlan`, `sanitizeOutboxError`, `BACKOFF_MS`.
- [`apps/worker/src/jobs/issueReminders.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts): Scheduled reminder producer (`-3`, `0`, `+1`, `+7` days).
- [`apps/worker/src/emails/render.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/emails/render.ts): React Email rendering for all 18 notification types (`payment.flagged`, Goal 5 #53: an online payment after move-out the landlord must refund).
- [`apps/worker/src/jobs/deliverOutbox.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts) & [`apps/api/test/notifications/outbox.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notifications/outbox.int.test.ts): Unit and integration tests.

## Self-check

<details>
<summary>1. Why do we write to <code>outbox</code> inside the domain transaction instead of calling Nodemailer right after <code>COMMIT</code>?</summary>
If the process crashes or restarts right after <code>COMMIT</code> and before Nodemailer runs, the email is lost forever. Writing to <code>outbox</code> in the same transaction makes notification creation atomic with the domain state change.
</details>

<details>
<summary>2. What does <code>FOR UPDATE SKIP LOCKED</code> accomplish in <code>runDeliverOutbox</code>?</summary>
If two worker instances query <code>outbox</code> at the exact same moment, Postgres locks each worker's claimed rows and makes the second worker skip locked rows rather than blocking or claiming duplicates.
</details>

<details>
<summary>3. What is the retry schedule if an SMTP server goes down for 3 hours?</summary>
<code>BACKOFF_MS</code> waits 1 minute after attempt 1, 5 minutes after attempt 2, 30 minutes after attempt 3, and 2 hours after attempt 4 (total ~2h36m). If attempt 5 still fails, the row transitions to <code>status = 'failed'</code> and appears in <code>admin_health</code>.
</details>

<details>
<summary>4. What happens if a landlord's organisation is suspended while an unpaid bill has an upcoming reminder?</summary>
Both <code>runIssueReminders</code> (filters <code>org.status = 'active'</code>) and <code>runDeliverOutbox</code> (skips suspended org events except <code>org.suspended</code>) suppress the reminder so suspended organisations generate no automated noise.
</details>
