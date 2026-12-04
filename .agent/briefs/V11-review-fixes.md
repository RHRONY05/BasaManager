# Brief V11-review-fixes (for: agy gemini-4-hydrogen-xhigh)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/04-API.md` § Notifications & push, § Socket.io events, § Outbox event types, `.agent/02-ARCHITECTURE.md` (outbox, worker), `.agent/03-DATABASE.md` (outbox, push_subscriptions, migrations rules), and **the review: `.agent/briefs/V11-review.md`** (Claude Opus review of PR #33). Fix every item in it; this brief summarises them.

Work in this worktree (`D:/Projects/bm-wt/V11`, branch `feat/V11`). Do not commit; the lead runs the checks and commits.

## Fix list
1. **[blocker] Per-recipient, per-channel delivery** (`apps/worker/src/jobs/deliverOutbox.ts` ~1183-1265). One recipient's push failure must never re-send emails or drop in-app rows for others. Push is best effort: 404/410 → delete subscription; any other push error → log (no endpoint/keys in logs) and continue. In-app rows are written once (idempotent: e.g. unique per outbox id + user, or check before insert). Record which recipients already got the email so a retry only re-sends what failed (simplest: a delivery-progress field in the row's payload/state, or one child outbox row per recipient+channel — pick the simplest that is idempotent and explain). Only email failures make the row retry. Add a worker test: 2 tenants, push for tenant A throws 500 → each tenant gets exactly 1 email and 1 in-app row, row ends `done`; email SMTP failure for one recipient → retry re-sends only to that recipient.
2. **Push endpoint SSRF** (`apps/api/src/modules/notifications/notifications.service.ts` ~229-243): when `APP_ENV` is `staging` or `production`, accept only https endpoints on known push-service hosts (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`, `*.web.push.apple.com`); reject IP-literal hosts everywhere except `test`/`dev`. Validation error code per 04 conventions. Tests.
3. **Subscription takeover + sign-out**: on POST with an endpoint that exists for another user, reassign only if the posted `p256dh` and `auth` keys equal the stored ones; else 409 `CONFLICT`. In the web `AuthContext.tsx` signOut: `pushSubscription.unsubscribe()` + `DELETE /api/push/subscriptions` (best effort, never blocks sign-out). Tests for both.
4. **Stale-lock double send** (deliverOutbox.ts ~1036-1074, ~1292-1347): timeouts on SMTP (nodemailer `connectionTimeout`/`socketTimeout`, e.g. 20 s) and web-push (`timeout` option, e.g. 10 s), keep both well under the 5-min stale window; final done/retry update must be conditional on the row still being locked by this worker (`WHERE id = $1 AND locked_at = $myLockedAt` or a lock token); stale recovery increments `attempts`. Test.
5. **Pre-V11 cutover**: remove the fixed-date constant (deliverOutbox.ts:31, :1126). Add a new SQL migration (`apps/api/prisma/migrations/<timestamp>_outbox_mark_legacy_auth_done/`) that marks pending outbox rows of auth types (`user.verify_email`, `user.password_reset`, `user.security_alert`, `invite.sent`) created before the migration ran as done (they were already sent synchronously by `deliverOutboxNow`-era code). Never edit an applied migration. Update `03-DATABASE.md`/`02` text that mentions the cutover.
6. **Reuse revocation scope** (`apps/api/src/modules/auth/auth.service.ts` ~350 and ~422): `emitSessionRevoked(user.id, { onlyFamilyId: session.familyId })`. Test.
7. **Worker org scoping** (deliverOutbox.ts ~294/486/586/738/801 and `resolveUsersByIds`): every lookup by id also filters `orgId` = the row's org; recipients kept only if they have an active membership in that org (tenants: active lease in that org). Test with a cross-org id in a payload → not delivered.
8. **Socket reconnect after token expiry** (`apps/web/src/.../RealtimeProvider.tsx` ~52-56): on `connect_error` with an auth reason, call the existing single-flight refresh, then `socket.connect()`; back off; stop on refresh failure (signed out). Component test.
9. **Org rooms** (`apps/api/src/realtime/io.ts` ~163-171): on connect, join `org:<id>` for each landlord/caretaker membership; when a membership is removed/revoked, make that user's sockets leave `org:<id>` (reuse the session-revocation emit plumbing if simpler). Test.
10. **Reminder dedupe**: new migration with a partial unique index on `outbox ((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey'`; `issueReminders.ts` inserts with `ON CONFLICT DO NOTHING` (tagged-template `$queryRaw`/`$executeRaw` only) and drops the full-table scan. Update `03-DATABASE.md`. Test.
11. `io.ts:143` make `prisma` required in deps (no optional skip of the revoked-session check).
12. `apps/web/src/sw.ts:194` reject links starting with `//` (and backslash variants) in the same-site check. Test.
13. `deliverOutbox.ts:438` security-alert text uses `payload.reason` (fallback generic text).
14. `deliverOutbox.ts:520` money in notification text formatted like the web (no `.00` for whole taka) — use the shared/domain money formatter.
15. The PR description is fixed by the lead (skip).

## Must pass (the lead runs and sends you failures)
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:int`, migrations apply on a fresh DB, `pnpm db:docs:check` (regenerate `docs/database/` with `pnpm db:docs` if the lead asks), learning docs (`docs/features/notifications.md`, `docs/concepts/notification-pipeline-outbox.md`) updated where behaviour changed (per-recipient delivery, cutover migration, dedupe index, org rooms).

## Do not
Weaken or delete existing tests; add dependencies; log endpoints/keys/tokens; use `any`/unexplained `as`.

## When done, reply with
1. Files changed per item number. 2. Any item you could not fix and why. 3. Doc ambiguities.
