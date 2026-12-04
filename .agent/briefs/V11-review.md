## Review: PR #33, V11 Notifications (N1–N4, B5), head 058dc36

**CHANGES REQUESTED** (1 blocker, 9 should, 5 nit)

CI is green (8/8). I also ran the V11 integration suites locally (15/15 pass). I wrote a throwaway probe (`zz-review-probe.int.test.ts`, deleted afterwards) to try to break the critical paths. Here is what it showed:

- **Delivery with one failing recipient: broken.** `bill.issued` went to two tenants on one lease, and one tenant had a push endpoint that returns 500. After 5 worker ticks, **each tenant had received 4 copies of the same email, there were 0 in-app `notifications` rows, and the outbox row was `failed`.**
- **Two workers at once: safe.** Two concurrent `runDeliverOutbox` calls over 20 rows gave 20 claimed, 20 sent and 0 duplicates.
- **Cross-user access: blocked.** `POST /notifications/:id/read` on another user's notification returns 404. The list and `read-all` never touch the other user's rows.
- **Locked preferences: enforced.** Disabling `user.security_alert` email or in-app returns 400 `VALIDATION_FAILED`.
- **Push subscription takeover: possible.** A tenant in **another org** can POST an endpoint that is already registered to another user. It returns 201 and `push_subscriptions.user_id` moves to the caller.
- **Push endpoint pointing at an internal host: accepted.** `https://127.0.0.1:6379/` was accepted (201). In prod only the `https:` scheme is checked, so the worker will POST to any host a user names.

### Blocker

1. **[blocker] `apps/worker/src/jobs/deliverOutbox.ts:1183-1265` (the `throw pushErr` at 1251, and the email send at 1196) · Problem:** a failure on one channel for one recipient throws for the whole outbox row. Emails and pushes already sent to the other recipients are sent again on every retry (up to 5 times). The in-app rows are only written at the end, so they are never written, and the row ends `failed`. My probe reproduced it: 4 identical emails per tenant and 0 notifications. Any tenant can trigger this on purpose by registering a push endpoint that always returns 5xx. Every `notice.posted` or `bill.*` that includes that tenant then spams everyone else and starves the in-app bell. That breaks the AC ("delivers in-app + email + push") and the idempotency rule.
   **Fix:**
   - (a) Make push best effort per subscription. On a non-404/410 error, log `{subscriptionId, statusCode}` and `continue`. Do not rethrow.
   - (b) Write the in-app `notifications` rows first, or independently of email and push. Then a channel failure can't block them.
   - (c) Make email resumable per recipient. Either fan out one child outbox row per recipient and channel, or record the delivered `(userId|email, channel)` keys on the row (for example `payload.delivered`, updated after each send) and skip them on retry.
   - Add an integration test: 2 recipients, push returns 500 for one of them. Expected: exactly 1 email each, 2 in-app rows, row `done`.

### Should

2. **[should] `apps/api/src/modules/notifications/notifications.service.ts:229-243` and `packages/shared/src/api/notifications.ts:202` · Problem:** the push endpoint can be any https URL, including IP literals and internal names. The worker then POSTs to it on every notification, which is a blind SSRF from the worker container. **Fix:** in staging and prod, accept only known push-service hosts: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`, `*.push.apple.com`. Reject IP literals and non-443 ports with `VALIDATION_FAILED`. Add an integration test.

3. **[should] `notifications.service.ts:245-259` and `apps/web/src/app/auth/AuthContext.tsx:113` (signOut) · Problem:**
   - The upsert keyed on `endpoint` silently moves an existing subscription from user A to any caller, even across orgs. The probe confirmed it.
   - Sign-out never removes the browser's subscription. On a shared phone, the previous tenant's bill amounts and payment notices keep showing on the lock screen after logout.

   **Fix:**
   - Server: when the existing row's `userId` differs, reassign only if the posted `keys.p256dh` and `keys.auth` match the stored keys. Otherwise return `CONFLICT`.
   - Client: in `signOut`, before `POST /auth/logout`, call `unsubscribeFromPush()` and `DELETE /api/push/subscriptions {endpoint}`. A failure there must not block logout.

4. **[should] `deliverOutbox.ts:1067-1074, 1036-1047, 1292-1299, 1331-1347` · Problem:** stale-lock recovery resets rows that are still being processed. A batch can outlive 5 minutes: nodemailer's default `socketTimeout` is 10 min and `webpush.sendNotification` has no timeout. When that happens, a second tick re-claims and re-sends those rows. The final `done`/retry updates are also unconditional, so the old worker overwrites the new one's state. **Fix:**
   - Create the transport with `connectionTimeout`/`greetingTimeout`/`socketTimeout` of 20–30 s.
   - Pass `{ timeout: 10_000 }` to `webpush.sendNotification`.
   - Make the done/retry/failed writes compare-and-set: `updateMany({ where: { id, status: 'processing', lockedAt: row.lockedAt } })` and log when the count is 0.
   - Increment `attempts` when recovering a stale lock, so a row that crashes the worker every time ends `failed` instead of looping forever.

5. **[should] `deliverOutbox.ts:31` and `:1126` (`PRE_V11_CUTOVER = 2026-12-04T00:00Z`) · Problem:** the cut-over is a guessed date, not the deploy moment. Auth rows created on staging between that instant and the V11 deploy were already mailed by the old synchronous `deliverOutboxNow`, and the worker will mail them again. The constant also stays in the code forever. In `APP_ENV=test` both paths still run: `deliverOutboxNow` sends synchronously and the row stays `pending` for the worker. **Fix:** replace the constant with a one-off data migration in this PR, which runs exactly at deploy:
   ```sql
   update outbox set status='done' where status='pending' and type in ('user.verify_email','user.password_reset','user.security_alert','invite.sent');
   ```
   Then delete `PRE_V11_CUTOVER`/`PRE_V11_AUTH_TYPES`. Also make `deliverOutboxNow` mark the rows it sent as `done`, or remove it and drive delivery in tests through `runDeliverOutbox`.

6. **[should] `apps/api/src/modules/auth/auth.service.ts:350` and `:422` · Problem:** refresh-token reuse detection revokes **one family** but calls `emitSessionRevoked(user.id)`. That signs out every device of the user, although their sessions remain valid. This PR added family rooms for exactly this case and fixed `users.service.ts`, but missed these two sites. **Fix:** `await emitSessionRevoked(user.id, { onlyFamilyId: session.familyId })` at both sites. Extend `io.test.ts`/an integration test so a second device stays connected after reuse in another family.

7. **[should] `deliverOutbox.ts:294, 486, 586, 738, 801` (lookups by id) and `:757, 815, 892, 916, 974, 1017` (`recipientUserIds`) · Problem:** the worker connects as `bm_worker` (BYPASSRLS). It loads bills, payments, leases, requests and notices by id alone, then takes the org from the loaded row (`billOrgId = bill.orgId`). Explicit `recipientUserIds` are resolved across the whole `users` table. `03-DATABASE.md` requires the worker to "always filter by `org_id` itself". A wrong or forged payload id would deliver another org's data. **Fix:**
   - Use `findFirst({ where: { id, orgId: effectiveOrgId } })` for every lookup. Skip the row and mark it `done` with a warning when nothing is found.
   - In `resolveUsersByIds`, take `orgId` and keep only users with an `active` membership in that org (auth types with no org are unchanged).

8. **[should] `apps/web/src/app/RealtimeProvider.tsx:52-56` · Problem:** the socket handshake needs a valid 15-minute access cookie. After any disconnect more than 15 minutes after the last refresh (sleep, network change), the middleware rejects the handshake. Socket.io does not retry middleware errors, so the live bell stops for good and the "Reconnecting" pill stays forever. **Fix:** on `connect_error` (`err.message` from the auth middleware), call the existing single-flight refresh used by `apiFetch`. Then call `socket.connect()`, with a capped backoff. Add a unit test with a mocked socket.

9. **[should] `apps/api/src/realtime/io.ts:163-171` · Problem:** no socket ever joins `org:<id>`. `deliverOutbox.ts:532, 631, 691` emit `bill:updated`/`payment:updated` to `org:<id>` as `04-API.md` specifies, but staff screens never receive them. A new tenant claim does not refresh `/l/payments` live. **Fix:** on connection, load the user's active memberships. Join `org:<orgId>` for each landlord and caretaker membership. Leave the room in the member-removal path (`orgs.service.ts:447`) next to `emitSessionRevoked`. Add an `io.test.ts` case.

10. **[should] `apps/worker/src/jobs/issueReminders.ts:108-134` · Problem:** `04-API.md` asks for "a unique key in outbox payload". This code does an unindexed `payload->>'dedupeKey'` scan, then an insert. Nothing in the database enforces uniqueness, so a Redis flush plus two concurrent runs can double-insert. The scan also costs O(outbox) per bill per day. **Fix:** have the architect add a migration with a partial unique index:
    ```sql
    create unique index outbox_reminder_dedupe on outbox ((payload->>'dedupeKey')) where type = 'bill.reminder';
    ```
    Insert with `ON CONFLICT DO NOTHING` via raw SQL, and drop the pre-select.

### Nit

11. **[nit] `apps/api/src/realtime/io.ts:143` · Problem:** `if (deps.prisma?.session)` silently skips the revoked-session check when prisma is absent. **Fix:** make `prisma` required and always check. Inject a fake in unit tests.

12. **[nit] `apps/web/src/sw.ts:194` · Problem:** `link.startsWith('/')` also accepts `//evil.example`, which `new URL` resolves off-origin. **Fix:** `link.startsWith('/') && !link.startsWith('//')`, or compare `new URL(link, origin).origin === origin`.

13. **[nit] `deliverOutbox.ts:438-439` · Problem:** every `user.security_alert` says "Reuse of a rotated session token was detected", whatever the cause. **Fix:** take the copy from `payload.reason`, with a generic fallback.

14. **[nit] `deliverOutbox.ts:520` (`formatTaka` from `pdf/receipt.template`) · Problem:** the bell shows "৳18,000.00" (see `bell-popover-390-dark.png`), while the rest of the UI shows "৳18,000". **Fix:** use the same BDT formatter the web uses (no paisa when the value is whole), or move one shared formatter into `@bm/shared`.

15. **[nit] PR description · Problem:** it lists `GET/PATCH /api/notifications/preferences`. The code and `04-API.md` use `GET/PUT /api/notification-preferences`. **Fix:** correct the description.

### Verified OK

- **Notification routes.** Every query is scoped to `userId` inside `db.$tx`. The routes return 404 for other users' notifications. Cursor pagination is deterministic. Locked types can't be disabled, and `resolvePreferences` ignores stored overrides for locked types too.
- **`room:join`.** Payload validated with Zod. Authorised per role: a landlord needs a building in their org; a caretaker needs an assignment; a tenant needs an active or notice lease, or the request's lease. Memberships must be `active`.
- **`session:revoked`.** In `users.service`, emission is family-scoped (except-current family on password change, only-family on revoke-device).
- **`deliverOutboxNow`.** It is a no-op unless `APP_ENV === 'test'`.
- **Concurrent claims.** The claim is a single CTE with `FOR UPDATE SKIP LOCKED`, and concurrent workers don't double-claim (probed).
- **Other worker behaviour.** Suspended orgs are skipped. 404/410 subscriptions are deleted. Errors are redacted before going to `last_error`. Socket emits happen after commit.
- **`applyLateFees`.** Writes `bill.late_fee` in the same transaction and skips suspended orgs.
- **Docs.** `docs/features/notifications.md` has all 15 sections; every code-walk path exists; the L0/L1/L2 SVGs are present.
- **UI checks.** `layout.spec.ts` covers `/account#notifications` and `/notifications`. `states.spec.ts` check 8 covers `/notifications`. I looked at the 360/390 screenshots: no overflow seen.
- **Still open:** the staging AC (in-app + email + push within 30 s on desktop Chrome) can only be proven after merge, so record it in PROGRESS.md.
