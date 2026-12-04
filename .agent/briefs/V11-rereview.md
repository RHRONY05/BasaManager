## Re-review: PR #33, V11 Notifications, head c83431a (fixes for review of 058dc36)

**APPROVE**: 0 blockers, 2 should, 4 nit. The shoulds can land in this PR or as a tracked follow-up before the prod tag.

I checked every item with `git diff 058dc36..c83431a` and ran a throwaway probe (`zz-rereview-probe.int.test.ts`, deleted afterwards). The full local int suite passed with the probe included (510/510).

### Previous items: verification

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 1 | Per-recipient delivery (blocker) | **Fixed** | In-app rows are committed first, together with a `_delivery` checkpoint (CAS). Email is resumable per recipient (`emailKeys`). Push is best effort per subscription. Probe: 6 ticks, push 500 for tenant A, SMTP failing permanently for tenant B. Result: A got exactly 1 email, B 0, 2 in-app rows, the good push sent once, row `failed` after 5 attempts. The new int tests cover "push 500 → 1 email each + 2 in-app + done" and "SMTP fails for one recipient → retry mails only that one". |
| 2 | Push endpoint SSRF | **Fixed** | Every env except test/dev requires https, default port, no credentials, no IP literal, and an allowlisted host (exact or suffix match with a label before the suffix). Int test covers 127.0.0.1, ports and foreign hosts. |
| 3 | Subscription takeover and sign-out | **Fixed** | A cross-user endpoint is reassigned only when `p256dh` and `auth` match; otherwise 409 `CONFLICT`. A P2002 race is retried once. `signOut` unsubscribes and calls DELETE as best effort before logout. |
| 4 | Stale-lock double send | **Fixed** | nodemailer 10 now merges `url` with the timeout keys (checked in `dist/cjs/nodemailer.js`), so the 20 s SMTP timeouts apply. web-push has a 10 s timeout. Every state write is CAS on `(id, processing, locked_at)`. `locked_at` is truncated to ms so the JS Date round-trip matches. Stale recovery increments `attempts` and fails the row at 5. A small residue remains (nit C). |
| 5 | Legacy-auth cutover | **Fixed, with notes** | The constant is removed. The migration marks only `pending` rows of the 4 auth types. `deploy.sh` runs `migrate` before swapping api/worker, so new-API rows are never wrongly marked done. Notes: the predicate `created_at <= now()` does nothing (nit D), and non-auth legacy rows are not handled (should B). |
| 6 | Reuse revocation scope | **Fixed** | Both sites call `{ onlyFamilyId: session.familyId }`. The int test keeps the other device connected. |
| 7 | Cross-org ids | **Fixed** | Every entity lookup is `findFirst({ id, orgId })`. A miss returns `null`, then the row is CAS-marked `done` with a warning. `resolveUsersByIds` requires an active membership in the org, and `lease.ended` also accepts `removed`. Org-typed events with no org are skipped. Int test covers a cross-org bill and cross-org `recipientUserIds`. |
| 8 | Socket reconnect after token expiry | **Fixed** | On an auth `connect_error` the client runs the single-flight refresh, then reconnects with capped exponential backoff. It stops when refresh fails. Component test added. |
| 9 | Org rooms | **Fixed** | Active landlord and caretaker memberships join `org:<id>` on connect. `leaveOrgRoom` runs before `emitSessionRevoked` on removal. Int test added. |
| 10 | Dedupe index + ON CONFLICT | **Fixed** | Partial unique index, and the `ON CONFLICT` target and predicate match it exactly. Probe: 3 concurrent inserts with the same key leave 1 row. V11 is the first code that writes `dedupeKey`, so no existing data can break the index build. `_delivery` rewrites keep `dedupeKey`. |
| 11 | `prisma` required in realtime deps | **Fixed** | |
| 12 | SW `//` links | **Fixed** | `sanitizeSameOriginPath` rejects `//`, backslashes and control characters, and compares origins. |
| 13 | Security-alert copy | **Fixed** | Uses `payload.reason`, with a generic fallback. |
| 14 | Money format | **Fixed** | `formatMoney` moved to `@bm/shared` and is used by both web and worker. |

Migrations vs `03-DATABASE.md`: both are hand-written SQL, timestamped after the last applied migration, and leave earlier migrations untouched. Both appear in the migrations table and the `outbox` row. Docs: `02`/`03`/`04` and `docs/features/notifications.md` + `docs/concepts/notification-pipeline-outbox.md` describe in-app-first, CAS, `_delivery`, resumable email, best-effort push, org rooms, the dedupe index and the cutover migration. The code-walk paths exist.

### Lead's question: socket emit failures (probe 2)

An emitter that throws synchronously after the in-app commit gave these results:
- **No duplicate in-app rows.** `_delivery.inAppUserIds` and `socketEmitted` were already committed.
- **No skipped email.**
- **But** the throw lands in the row-level catch. The row burns 1 attempt and every email waits one backoff (1 min). The retry never re-emits, so the live `notification:new` and `bill:updated` events are lost.

In production the real failure mode is different. `Emitter.emit` calls `redisClient.publish()` without awaiting it. With ioredis `maxRetriesPerRequest: 2`, a Redis hiccup rejects that promise, and no one handles the rejection. On Node 22 an unhandled rejection terminates the worker mid-batch, and the claimed rows wait out the 5-min stale lock (+1 attempt each). So emits are not best effort today.

### Findings

1. **[should] `apps/worker/src/jobs/deliverOutbox.ts:298` and `:1515-1531` · Problem:** socket emits are not best effort. A sync throw retries the row: emails are delayed, an attempt is consumed, and the live events are dropped. An async `publish` rejection is unhandled and crashes the worker on Node 22.
   **Fix:**
   - Build the emitter on a guarded client: `new Emitter({ publish: (ch: string, msg: string | Buffer) => ctx.redis.publish(ch, msg).catch((err) => ctx.logger.warn({ err }, 'socket emit failed')) })`.
   - Wrap the emit block at 1515-1531 in `try { … } catch (err) { ctx.logger.warn({ outboxId: row.id, err }, 'socket emit failed; continuing') }`.
   - Add a worker test with an emitter whose `emit` throws. Expected: row `done` on the first tick, 1 email per recipient, 1 in-app row each.

2. **[should] `apps/api/prisma/migrations/20261204000000_outbox_mark_legacy_auth_done/migration.sql` · Problem:** `main` (staging, and prod at v0.3.0) already writes `bill.issued`, `bill.late_fee`, `payment.claim_submitted`, `payment.rejected` and `payment.voided` outbox rows that no worker ever delivered. On the first V11 deploy the worker will send all of them at once: weeks-old "late fee applied" and "payment rejected" emails and pushes to every tenant. The migration only settles auth types.
   **Fix:** in a new migration (`20261204000200_outbox_settle_stale_legacy`), add `update outbox set status='done', locked_at=null, updated_at=now() where status='pending' and created_at < now() - interval '24 hours';`. Alternatively, record in `PROGRESS.md` and the feature page that the backlog is delivered on purpose. Do not edit the existing migration if it has already been applied anywhere.

3. **[nit] `deliverOutbox.ts:1568` and `:1594` (stale-lock residue) · Problem:** the lock token is taken once, at batch claim. A batch of 50 rows with slow SMTP can still pass 5 minutes. A row whose in-app step is already done then sends one email before the CAS persist notices the lost lock, so one duplicate email per affected row.
   **Fix:** at the start of each row, CAS-refresh `locked_at = date_trunc('milliseconds', now())` where `(id, processing, old locked_at)`. Skip the row when the count is 0, and use the new value as the row's lock token.

4. **[nit] `20261204000000_outbox_mark_legacy_auth_done/migration.sql:11` · Problem:** `AND created_at <= now()` is always true inside the migration transaction. The real cut-over is the moment the migration runs. **Fix:** drop the predicate, or keep it with a comment that says so. No behaviour change.

5. **[nit] `apps/api/src/config/mailer.ts:22-45` (`deliverOutboxNow`) · Problem:** the second half of the old item 5 is still open. In `APP_ENV=test` auth emails are sent synchronously and also left `pending` for the worker, so tests that drive the worker see two copies. **Fix:** remove `deliverOutboxNow` and drive auth mail in tests through `runDeliverOutbox`, or have it mark the rows it sent as `done`.

6. **[nit] `apps/api/src/realtime/io.ts:202` · Problem:** `joinStaffOrgRooms` runs unawaited after connect. If the membership is removed (and `leaveOrgRoom` runs) between its query and its `socket.join`, the socket stays in `org:<id>`. The window is tiny, and the following `emitSessionRevoked` disconnect usually covers it. **Fix:** after joining, re-check that the membership is still active, or await the join inside the `io.use` middleware before calling `next()`.

### CI (`gh pr checks 33` at review time)

lint-typecheck, unit, integration, docs, security, CodeQL, and images (build + migrate) pass. **e2e: still pending** (not started when checked). Merge only after e2e is green.
