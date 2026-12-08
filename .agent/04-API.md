# 04 — API contract

Base path `/api`. JSON in and out. Every request and response body has a Zod schema in
`packages/shared/src/api/<module>.ts`; the route validates input with it and the web client is typed by
it. The architect also generates `docs/reference/openapi.json` from those schemas (`zod-to-openapi`)
in CI, so docs and code can't drift.

## Conventions
- **Success:** `{ "data": … }` (lists: `{ "data": [...], "page": { "nextCursor": string|null } }`, cursor
  pagination, `limit` 1–100, default 25).
- **Error:** HTTP status + `{ "error": { "code": "SNAKE_CASE", "message": "human sentence", "details"?: [{ "path": "field", "message": "…" }], "requestId": "…" } }`.
  Codes live in `packages/shared/src/errors.ts`. The UI shows `message`; the code drives special handling.
- Standard codes: `VALIDATION_FAILED` 400 · `UNAUTHENTICATED` 401 · `FORBIDDEN` 403 · `NOT_FOUND` 404 (also
  used for "exists but not yours", never leak existence) · `CONFLICT` 409 · `RATE_LIMITED` 429 ·
  `PAYLOAD_TOO_LARGE` 413 (JSON body over 100 kB; malformed JSON and any other client-caused 4xx such as a bad `%` path or unsupported charset are `VALIDATION_FAILED`) ·
  `ORG_SUSPENDED` 423 · `INTERNAL` 500.
- Specific codes (one code → one status, `errorStatus` in `errors.ts`): `TOKEN_INVALID` 400 ·
  `INVALID_CREDENTIALS` 401 · `ACCOUNT_LOCKED` 423 (kept in `ErrorCode` but no route returns it since V16:
  a locked account answers `INVALID_CREDENTIALS`) · `SESSION_REVOKED` 401 · `INVITE_EMAIL_MISMATCH` 403 ·
  `LANDLORD_MUST_TRANSFER` 409 · `READING_REQUIRED` 409 · `READING_LOWER_THAN_PREVIOUS` 400 (with a
  `details` entry for `reading`) · `DUPLICATE_REFERENCE` 409 · `INVALID_TRANSITION` 409 · `UNSUPPORTED_MEDIA_TYPE` 415 · `EMAIL_NOT_VERIFIED` 403 (V16: the
  signed-in user's email is not verified yet; see "Verified email" below). Where a route
  below says "`CONFLICT` `X`", the response code is `X` with status 409. Adding a code = add it to
  `ErrorCode` and `errorStatus` and to this list.
- Clients branch on `error.code`, never on the status (several codes share 401). The web client tries
  `POST /auth/refresh` once only on `UNAUTHENTICATED`; `INVALID_CREDENTIALS` and `SESSION_REVOKED` never
  trigger a refresh.
- `details[].path` is the Zod issue path joined with `.` (`items.0.amountPoisha`; `''` = whole input),
  built by `toErrorDetails(issues)` from `errors.ts` on both sides. `requestId` is the `X-Request-Id`
  of the request (also on 5xx).
- Schemas: success bodies are built with `dataEnvelope(schema)` / `listEnvelope(schema)` from
  `api/common.ts`; list routes take `cursorQuerySchema` (`cursor` opaque string ≤ 512, `limit` coerced
  from the query string); `/:id` params use `idParam` (RFC 9562 UUID: fixtures must use real v4 UUIDs).
- **Auth columns** below: `public`, `user` (any signed-in user), or roles `L` landlord, `C` caretaker
  (only assigned buildings), `T` tenant (only own leases), `A` platform admin. Org-scoped routes need
  header `X-Org-Id`.
- Mutations are idempotent where the table says so; clients may send `Idempotency-Key` on payment and
  bill-issue routes (stored 24 h in Redis; a repeat returns the first response).
- Every unsafe method needs the CSRF header (see 02).
- **Passwords** (V16 L4): every password field (`signup`, `login`, `reset-password`, `invites/:token/accept`,
  `me/change-password`, `DELETE /me`) is at most **256 characters**; longer is `VALIDATION_FAILED` before any
  argon2 work or token check.
- **Verified email** (V16 M1, 01 A1): `POST /buildings`, `POST /leases`, `POST /leases/:id/resend-invite` and
  `POST /org/invites` answer **403 `EMAIL_NOT_VERIFIED`** while the signed-in user's email is unverified
  (`requireVerifiedEmail`, after the role check; nothing is created). Reading stays open.
- **Mail limits** (V16 M1): the mails anyone can trigger (verification on signup and resend, password reset,
  staff invites, tenant invites on lease create and resend) are capped at **3 per recipient address per hour**
  (Redis `rl:mail:<sha256(email)>`). Over the cap the mail is skipped **silently**: the response is exactly the
  normal one, the account / invite / lease is still created, no outbox row is written. The counter is one atomic
  Lua `INCR` + `EXPIRE` (window starts at the first mail). "Account locked" alerts have their own budget,
  `rl:mail:alert:<sha256(email)>`, **1 per hour**, so they never use up the reset/verify mails.
- **Login lockout** (V16 L1): 5 wrong passwords in a row lock the account for 15 minutes (`users.failed_login_count`,
  `locked_until`). While locked, every attempt (even with the right password) answers the **same 401
  `INVALID_CREDENTIALS`** with the same message as a wrong password, after the same argon2 work, so the response
  never tells whether an email exists or is locked. The attempt that starts the lock queues one
  `user.security_alert` (payload `alert: 'account_locked'`, "Account locked" email) to the account owner,
  fire-and-forget (it never delays the answer), within its own 1-per-hour alert budget (skipped silently over
  it; the lock still applies).
  `POST /me/change-password`, `DELETE /me` and the existing-user branch of `POST /invites/:token/accept` use the
  same counter and lock.

## Auth & account — `/api/auth`, `/api/me`
| Method & path | Auth | Input | Behaviour | Errors |
|---|---|---|---|---|
| `POST /auth/signup` | public | `{email, password, fullName, orgName}` | Creates user + org + landlord membership in one tx; sends verify email (mail limit); signs in. Returns the same 200 body even if the email already exists (no account enumeration): same argon2 work and the same `bm_csrf` cookie, but nothing is created, no email is sent and **no session cookies** (`bm_at` / `bm_rt`) are set: that missing session is the one difference left (a new session would sign the caller into someone else's account) | Weak password |
| `POST /auth/verify-email` | public | `{token}` | Marks verified | `TOKEN_INVALID` (expired/used/unknown, one code for all) |
| `POST /auth/resend-verification` | user | — | Max 3 per hour per user (`RATE_LIMITED`); the mail also counts against the per-address mail limit (signup mail included), over it the answer is still 200 and nothing is sent | `RATE_LIMITED` |
| `POST /auth/login` | public | `{email, password}` | argon2 verify; on success new session family + cookies; resets fail count. Lockout: see "Login lockout" above | `INVALID_CREDENTIALS` (same for unknown email, deleted account and a locked account), `RATE_LIMITED` (10/min/IP) |
| `POST /auth/refresh` | refresh cookie | — | Rotate refresh, new access | `SESSION_REVOKED` (reuse detected → whole family revoked) |
| `POST /auth/logout` | user | — | Revoke current session, clear cookies | — |
| `POST /auth/logout-all` | user | — | Revoke all sessions, disconnect sockets | — |
| `POST /auth/forgot-password` | public | `{email}` | Always 200 with the same body; email only if the user exists and the address is under its mail limit | `RATE_LIMITED` |
| `POST /auth/reset-password` | public | `{token, password}` | Sets password, revokes **all** sessions, signs in on this device | `TOKEN_INVALID` |
| `GET /auth/google/start` | public | `?invite=<token>` optional | Redirect to Google with state + PKCE | — |
| `GET /auth/google/callback` | public | code, state | Link / create / accept invite; redirect to app | redirect to `/login?error=google_failed` |
| `GET /invites/:token` | public | — | Invite preview: org name, role, inviter, email (masked), `emailMatchesCurrentUser`, `userExists` | `TOKEN_INVALID` |
| `POST /invites/:token/accept` | public or user | `{password?, fullName?}` | New user: create + verify (email proven by the link) + membership. Existing user: verify password + login protections (lockout, active account) + join membership. Signed-in user: email must match | `INVITE_EMAIL_MISMATCH`, `TOKEN_INVALID`, `CONFLICT`, `INVALID_CREDENTIALS` (also while locked) |
| `GET /me` | user | — | `{user, memberships:[{membershipId, orgId, orgName, role, status}]}` | — |
| `PATCH /me` | user | `{fullName?, phone?}` | | |
| `POST /me/change-password` | user | `{currentPassword, newPassword}` | Revokes other sessions. A wrong `currentPassword` counts toward the login lockout; while locked every attempt is `INVALID_CREDENTIALS` and nothing changes. Per-IP `authSensitive` limit (30/min) | `INVALID_CREDENTIALS`, `RATE_LIMITED` |
| `DELETE /me` | user | `{password, confirmation:'DELETE'}` (V15: a Google-only account first sets a password via "Forgot password") | A8 deletion flow (03); order: confirmation 400 → password 401 (counts toward the login lockout; while locked always 401, V16) → org owner 409. Per-IP `authSensitive` limit (30/min) | `INVALID_CREDENTIALS`, `LANDLORD_MUST_TRANSFER`, `RATE_LIMITED` |
| `GET /me/sessions` · `DELETE /me/sessions/:id` | user | | List devices / revoke one | |
| `GET /public-config` | public | | `{appEnv, sentryDsn, vapidPublicKey}` | |

## Organisation & staff — `/api/org`
| Method & path | Auth | Notes |
|---|---|---|
| `GET /org` · `PATCH /org` | L (C,T read name) | name |
| `GET /org/members` | L | members with role, status, buildings |
| `POST /org/invites` | L (verified email) | `{email, role:'caretaker', buildingIds}` (tenant invites go through leases) → email (mail limit). `CONFLICT` if an open invite exists. `EMAIL_NOT_VERIFIED`. At most **50 staff invites per org per rolling 24 h** (counted from `invitations` under a transaction-scoped advisory lock per org, so parallel requests cannot both pass), the next is 429 `RATE_LIMITED` |
| `GET /org/invites` · `DELETE /org/invites/:id` | L | list / revoke (returns `CONFLICT` if already accepted or already revoked) |
| `PUT /org/members/:membershipId/buildings` | L | `{buildingIds}` caretaker assignment; sockets of that user re-joined |
| `DELETE /org/members/:membershipId` | L | remove caretaker (tenants are removed by ending leases) |

## Buildings & units
| Method & path | Auth | Notes |
|---|---|---|
| `GET /buildings` | L, C (assigned), T (own) | with occupancy counts for L/C |
| `POST /buildings` · `PATCH /buildings/:id` | L | billing settings validated (03 checks). `POST` needs a verified email (`EMAIL_NOT_VERIFIED`) |
| `POST /buildings/:id/archive` | L | `CONFLICT` if live leases |
| `GET /buildings/:id/units` | L, C | unit + current lease summary + occupancy |
| `POST /buildings/:id/units` · `PATCH /units/:id` · `POST /units/:id/archive` | L | charges included as `charges:[{name, amountPoisha}]` |

## Leases & tenants
| Method & path | Auth | Notes |
|---|---|---|
| `POST /leases` | L (verified email: `EMAIL_NOT_VERIFIED`) | `{unitId, tenantEmail, tenantName, startDate, monthlyRentPoisha, depositPoisha, householdSize, charges, moveInReading?}` → lease `pending` + tenant invite email. If the start is after this month's bill day, the first prorated bill is created when the lease becomes `active` (invite accepted or `startDate` reached, whichever is later) |
| `GET /leases?status=&buildingId=` | L, C | |
| `GET /leases/active?unitId=` | L, C, T(own) | Returns active lease. T passes no query (returns own active lease); L, C pass `?unitId=<uuid>`. `NOT_FOUND` if none |
| `GET /leases/:id` | L, C, T(own) | lease, tenants, deposit held, credit, dues |
| `POST /leases/:id/deposit` | L | deposit entry |
| `POST /leases/:id/notice` | L, T(own) | `{moveOutDate}` → status `notice` |
| `GET /leases/:id/settlement-preview` | L | `?moveOutDate=&moveOutReading=` → the `LeaseSettlement` (below) for that date; writes nothing. Same validation and errors as `end` |
| `POST /leases/:id/end` | L | `{moveOutDate, moveOutReading?}` → `{leaseId, status, endDate, settlement, settlementFileId}`. One tx: the final bill of the move-out month (created prorated; a draft rewritten prorated; an **issued/paid** one gets `adjustment` lines labelled `Move-out proration: …` (prorated − billed) for rent and each billed fixed charge, plus a move-out `electricity` line on submeter units), deposit entries (`applied_to_dues`, `refunded`), the bills settled oldest first from the applied deposit + lease credit (`credit_entries`, Rule 7), lease → `ended` / `ended_with_dues`, tenants' memberships `removed` (unless they live on in another lease), outbox `lease.ended` (link `/account`) + settlement `pdf.render`. Errors: `VALIDATION_FAILED` `moveOutDate` (before the lease start; in a month after the current Dhaka month; in a month before the latest bill of the lease), `VALIDATION_FAILED` `moveOutReading` (submeter unit without a reading, or lower than the previous reading), `FORBIDDEN` (not landlord), `NOT_FOUND`, `CONFLICT` (lease not `active`/`notice`), `CONFLICT` "Issue or void the draft bills of earlier months first" (a `draft` bill of a month before the move-out month exists), `CONFLICT` "Resolve pending payment claims and online payments first" (the lease has a `pending_claim` payment or an `initiated` SSLCommerz intent; 07-BILLING Rule 8.6) |
| `POST /leases/:id/resend-invite` | L (verified email) | New invite token, old one revoked; mail limit applies. `EMAIL_NOT_VERIFIED` |
| `POST /leases/:id/cancel` | L | Cancels pending lease (no held deposit, no accepted tenant) and revokes open invitations; `end_date` = today's Asia/Dhaka date (`CONFLICT`, `NOT_FOUND`) |
| `GET /tenants/:membershipId/history` | L | T5 |

`LeaseSettlement` (Rule 7, `packages/shared/src/api/leases.ts`): `moveOutDate`; `finalBill` `{billId, lines[{kind, label, amountPoisha}], totalPoisha}` or `null` (only when the month's bill is `void`): for an issued month it lists the bill's own lines plus the lines the move-out adds, and `totalPoisha` is the adjusted total; `unpaidBills[{billId, periodMonth, balancePoisha}]` (open bills **other than** the final bill); `totalDuesPoisha` (unpaid balances + the final bill's balance); `depositHeldPoisha`; `creditPoisha` (lease credit, plus what an adjusted paid bill hands back); `depositAppliedPoisha` = max(0, min(held, totalDues)); `depositRefundedPoisha` = held − applied; `creditRefundedPoisha` = max(0, refund − deposit refunded) (lease credit paid back); `settlementPoisha`, `refundPoisha`, `amountOwedPoisha`; `outcome` (`refund`/`tenant_owes`/`even`); `leaseStatus` (`ended`/`ended_with_dues`); `warnings: string[]` (things to check, e.g. a lease charge found on no `fixed_charge` line of an issued move-out bill, so it was not prorated).

Payments on an `ended`/`ended_with_dues` lease are accepted (Rule 5); when one brings an `ended_with_dues` lease's open balance to 0 the lease becomes `ended` in the same transaction.

## Billing
| Method & path | Auth | Notes |
|---|---|---|
| `GET /bills?status=&buildingId=&month=&leaseId=` | L, C, T(own) | `overdue` derived flag in each item (today = the Asia/Dhaka date, 07-BILLING) |
| `GET /bills/:id` | L, C, T(own) | lines with explanation meta, allocations, receipts |
| `POST /bills/:id/issue` | L | from `draft`; `CONFLICT` `READING_REQUIRED` if `needs_reading`; applies credit (Rule 5); outbox `bill.issued` |
| `POST /bills/issue-ready` | L | `{buildingId, month}` issues all drafts without missing readings; returns counts |
| `POST /bills/:id/adjustments` | L | `{amountPoisha (signed), reason}`; `CONFLICT` if paid/void |
| `POST /bills/:id/late-fee/waive` | L | `{reason}` |
| `POST /bills/:id/void` | L | only if no allocations |
| `GET /readings?buildingId=&month=` | L, C | units with submeter + last reading + current (prev and the draft bill come from the unit's `active` or `notice` lease) |
| `PUT /readings` | L, C | `{unitId, month, reading, meterReplaced?, newMeterStart?}` upsert until the bill is issued; Rule 3 validation `READING_LOWER_THAN_PREVIOUS`. The unit's live lease (`active` or `notice`) gives `prev` (its move-in reading for its first bill) and its draft is updated |
| `POST /billing/run` | L | manually trigger draft generation for `{buildingId, month}` (same idempotent code as the job; `active` and `notice` leases) |
| `GET /dues` | T | B8: unpaid bills oldest first + credit + total |

## Payments & receipts
| Method & path | Auth | Notes |
|---|---|---|
| `POST /payments/claims` | T(own) | `{leaseId, amountPoisha, method:'cash'|'bkash'|'nagad'|'bank', reference?, paidOn, proofFileId?}` → `pending_claim`; outbox to staff. `CONFLICT` `DUPLICATE_REFERENCE`. `proofFileId` must be the caller's own `payment_proof` upload (`NOT_FOUND` if unknown, `CONFLICT` if someone else uploaded it or it already backs another payment that is not `rejected`: a proof of a rejected claim may be attached again) |
| `POST /payments` | L, C | record a confirmed payment directly (same fields) → Rule 5 allocation + receipt in one tx. **409 `CONFLICT`** when the lease is `ended` (settlement final), or `ended_with_dues` and the amount is above its open dues (Rule 8.6); nothing is written. `proofFileId` (V16 M3): the file row is locked; `NOT_FOUND` if unknown, **409 `CONFLICT`** if the caller did not upload it or it is already linked to another payment that is not `rejected` (no payment is created) |
| `POST /payments/:id/confirm` · `POST /payments/:id/reject` | L, C | reject needs `{reason}`. Confirm: **409 `CONFLICT`** when the claim's lease is `ended`, or `ended_with_dues` and the claim is above its open dues (the claim stays `pending_claim`; reject it and handle the money by hand) |
| `POST /payments/:id/void` | L | `{reason}` Rule 6. `CONFLICT` "Payments of an ended lease can't be voided; record an adjustment instead" when the lease is `ended` / `ended_with_dues` (Rule 7) |
| `GET /payments?leaseId=&status=` | L, C, T(own) | |
| `GET /receipts/:id/download` | L, C, T(own) | expiring signed URL (PDF rendered if missing → `202 {status:'rendering'}`) |
| `POST /payments/sslcommerz/init` | T(own) | `{leaseId, amountPoisha}` (min ৳100, max = dues + one month's rent) → `{gatewayUrl, tranId}` |
| `POST /payments/sslcommerz/ipn` | public (SSLCommerz) | form-encoded; validation API call; Rule 8. Always 200 to the gateway once handled; logs + Sentry on failures. When the lease has ended (or the amount is above the open dues of an `ended_with_dues` lease) nothing is recorded: the intent becomes `flagged`, outbox `payment.flagged` to the landlord, warn log (Rule 8.6) |
| `POST /payments/sslcommerz/return/:result` | public | `success|fail|cancel` browser return (form POST from gateway) → 303 redirect to `/pay/result?tran=…`; **changes nothing** |
| `GET /payments/sslcommerz/intents/:tranId` | T(own) | status for the result page (polls until not `initiated`, max 60 s; then shows "we'll notify you") |
| `GET /payments/sslcommerz/mock-gateway` | dev/test only | simulated SSLCommerz gateway interface for automated and manual tests |
| `POST /payments/sslcommerz/mock-complete` | dev/test only | simulates immediate IPN dispatch and browser callback redirect |

## Maintenance
| Method & path | Auth | Notes |
|---|---|---|
| `POST /maintenance` | T(own lease) | `{leaseId, category, priority, title, description, photoFileIds (≤3)}` |
| `GET /maintenance?status=&active=&buildingId=&priority=&assignedToMe=` | L, C, T(own) | `active=true` → status in open, assigned, in_progress, resolved (`status` wins if both given). Order: `status=closed` → `closedAt desc`; tenant callers → `createdAt desc`; staff otherwise → `priority desc, createdAt asc` (working queue); cursor follows the order |
| `GET /maintenance/:id` | L, C, T(own) | with events timeline |
| `POST /maintenance/:id/assign` | L, C | `{membershipId}` caretaker of that building |
| `POST /maintenance/:id/status` | L, C (forward), T (`closed` from `resolved`, `reopen` within 7 days) | `{to: 'in_progress'\|'resolved'\|'closed'\|'open', note?}`; one step forward at a time (staff: `assigned→in_progress→resolved→closed`); `to:'open'` from `resolved` is the tenant's reopen; `assigned` only via `/assign`; reopen clears the assignee. Invalid transition → `CONFLICT` `INVALID_TRANSITION` |
| `POST /maintenance/:id/comments` | L, C, T(own) | `{body, fileId?}` |

## Notices, documents, files
| Method & path | Auth | Notes |
|---|---|---|
| `GET /notices?buildingId=` | L, C, T(own building) | active (not expired/deleted), pinned first |
| `POST /notices` · `PATCH /notices/:id` | L, C(assigned) | `POST`: outbox `notice.posted`, emit `notice:posted` to `building:<id>` and `building:<id>:staff` after commit |
| `DELETE /notices/:id` | L | soft delete (`deleted_at`); assigned caretaker `403`, unassigned or other org `404`; returns `200 {data:{deleted:true}}` (01: caretakers cannot delete anything) |
| `POST /files` | user + org | multipart `file`, `kind` (`'payment_proof'`\|`'document'`\|`'maintenance_photo'`); returns `{fileId}`; 5 MB, sniffed, EXIF stripped, max 2000 px, 400 px thumbnail; `415` `UNSUPPORTED_MEDIA_TYPE` for executables or unknown types, and for images over **40 megapixels** (decompression-bomb guard, V16 M2: sharp `limitInputPixels`, `sequentialRead`, one decode at a time) or that sharp cannot read; `429` `RATE_LIMITED` above 30 uploads per user per 10 minutes |
| `GET /files/:id/url?variant=thumb` | per file kind rules | expiring signed URL (5 min); `variant=thumb` for image thumbnails |
| `GET /files/local/:id` | signed query (`exp`, `sig`) | local driver only (dev/test): serves the file if the HMAC and expiry are valid |
| `GET /leases/:id/documents` · `POST /leases/:id/documents` | L, T(own) | `{kind, fileId}` |
| `DELETE /documents/:id` | L | D3: removes the row and the storage object; lease tenant `403`, others `404`; returns `200 {data:{deleted:true}}` |

## Notifications & push
| Method & path | Auth | Notes |
|---|---|---|
| `GET /notifications?cursor=` · `GET /notifications/unread-count` | user | |
| `POST /notifications/:id/read` · `POST /notifications/read-all` | user | |
| `GET /notification-preferences` · `PUT /notification-preferences` | user | security types can't be disabled → `VALIDATION_FAILED` |
| `POST /push/subscriptions` · `DELETE /push/subscriptions` | user | `{endpoint, keys:{p256dh, auth}}` keyed by endpoint; in `staging`/`prod` allows only `https:` port 443 on known push hosts (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`, `*.push.apple.com`), no IP literals (`VALIDATION_FAILED`); cross-user endpoint reassign requires matching `p256dh` + `auth` keys else `409 CONFLICT` |

## Reports & dashboards
| Method & path | Auth | Notes |
|---|---|---|
| `GET /dashboard/landlord?month=` | L | billed, collected, outstanding, occupancy, open requests by priority, last 6 months collected vs billed |
| `GET /dashboard/caretaker` | C | readings missing, pending claims, my requests |
| `GET /dashboard/tenant` | T | dues, due date, latest notice, open requests |
| `POST /reports/statements` | L | `{buildingId, month}` or `{leaseId, from, to}` → `202 {fileId}` (render queued) |

## Admin — `/api/admin`
| Method & path | Auth | Notes |
|---|---|---|
| `GET /admin/orgs?cursor=&q=` | A | from `admin_org_overview` view |
| `POST /admin/orgs/:id/suspend` · `/reactivate` | A | suspend: `{reason}` (3..500), outbox `org.suspended` emails the landlord (written in the org-less admin context: `org_id` NULL, `payload.orgId` + `recipientUserIds`; open sockets of the org's members leave its realtime rooms after commit); reactivate: `{reason?}` (not stored), no email. Wrong state → 409 `INVALID_TRANSITION` |
| `GET /admin/health` | A | job runs (last 50), failed outbox, flagged/stuck intents, counts |

## Health
`GET /health` → `{status:'ok', release}`. `GET /ready` → 200 when DB + Redis respond within 1 s, else 503.
Both are **probe endpoints with bare bodies** (no `{data}` envelope, schemas `healthResponseSchema` /
`readyResponseSchema` in `api/health.ts`): `/ready` answers `{status:'ready'|'not_ready', checks:{db, redis}}`
with 200 or 503 (the 503 body is this shape, not an error body). `GET /public-config` is an app route and
**is** enveloped: `{data:{appEnv, sentryDsn: string|null, vapidPublicKey: string|null}}`
(`publicConfigResponseSchema`). `docs/reference/openapi.json` is generated by `pnpm openapi`
(`scripts/openapi.mjs`); `pnpm openapi:check` fails when it is stale. Each new route adds its
`registerPath` there in the same commit.

## Test-only routes (mounted only when `APP_ENV=test`; env.ts refuses otherwise)
`POST /test/clock` `{now: ISO | null}` sets/clears the clock for api + worker (worker reads it from Redis
key `test:clock`). `POST /test/run-job` `{job}` runs a worker job synchronously. Used by e2e only.

## Socket.io events (server → client)
| Event | Room | Payload |
|---|---|---|
| `notification:new` | `user:<id>` | `{id, type, title, link}` |
| `bill:updated` | `user:<tenantId>`, `org:<id>:landlord`, `building:<buildingId>:staff` | `{billId, status}` |
| `payment:updated` | `user:<tenantId>`, `org:<id>:landlord`, `building:<buildingId>:staff` | `{paymentId, status}` |
| `maintenance:updated` | `request:<id>`, `org:<id>:landlord`, `building:<buildingId>:staff` (never plain `building:<id>`, which tenants join) | `{requestId, status, eventId}`; also emitted by `autoCloseRequests` |
| `notice:posted` | `building:<id>`, `building:<id>:staff` (V15) | `{noticeId}` |
| `file:ready` | `user:<id>` | `{fileId, kind}` |
| `session:revoked` | `user:<id>` / `family:<id>` | `{}` → client signs out (reuse detection targets `family:<id>`) |
Staff (`landlord`/`caretaker`) sockets auto-join `org:<id>` on connect (and leave via `leaveOrgRoom` on removal); landlords also auto-join `org:<id>:landlord`, caretakers `building:<id>:staff` for each assigned building. When a caretaker is unassigned or a membership is removed, the server makes that user's sockets leave the affected rooms (lease end: V15, see 08-TASKS). The handshake is refused when the `Origin` header differs from `APP_URL`'s origin, and on `staging`/`prod` also when it is missing (allowed missing only in `dev`/`test`). Client → server: `room:join` `{type:'request'|'building', id}` (authorised server-side), `room:leave`.

## Outbox event types
`user.verify_email`, `user.password_reset`, `user.security_alert`, `invite.sent`, `bill.issued`,
`bill.reminder` (`{billId, kind:'before'|'due'|'overdue1'|'overdue7'}`), `bill.late_fee`,
`payment.claim_submitted`, `payment.confirmed`, `payment.rejected`, `payment.voided`,
`payment.flagged` (`{reason:'after_move_out', leaseId, tranId, amountPoisha, title, body, link}`, landlord only, locked in-app + email),
`maintenance.created`, `maintenance.updated` (staff links by role: `/l/maintenance?request=<id>` for landlords, `/c/maintenance?request=<id>` for caretakers), `notice.posted`, `lease.ended`, `org.suspended`,
`statement.monthly`, `pdf.render`.

## Scheduled jobs (worker, Asia/Dhaka)
| Job | When | Does |
|---|---|---|
| `generateBills` | daily 00:10 | For buildings whose `bill_day` is today: Rule 1 for every `active` or `notice` lease |
| `applyLateFees` | daily 00:20 | Rule 4; skips bills of `ended` / `ended_with_dues` leases (no automatic charges after move-out) |
| `issueReminders` | daily 09:00 | skips bills of `ended` / `ended_with_dues` leases; 3 days before, on, +1, +7 days after due → outbox (deduplicated by `(billId, kind)` in Redis + `ON CONFLICT DO NOTHING` on `outbox_reminder_dedupe` index `(payload->>'dedupeKey')`) |
| `recheckPaymentIntents` | every 10 min | Rule 8.5; `expired` after 24 h |
| `autoCloseRequests` | daily 01:00 | `resolved` for ≥ 7 days (`now >= resolved_at + 7 d`, the moment the tenant's reopen window ends) → `closed` |
| `monthlyStatements` | 1st, 06:00 | building statements for last month (queued as `pdf.render`, rendered by `renderStatements`) → `statement.monthly` "statement ready" email (payload `{ month, buildingId, buildingName, fileId, link, dedupeKey }`) linking to `/l/reports?statement=<fileId>`, where the page polls and offers that exact PDF; a suspended org's queued `pdf.render` rows stay `pending` and render after reactivation |
| `retention` | daily 03:30 | documents of leases ended > 365 days, expired tokens/sessions, done outbox > 30 days, retry failed object deletes |
| `deliverOutbox` | every 15 s | see 02 |
Each job: Redis lock `lock:job:<name>` (TTL = expected run × 2) + its own DB idempotency, writes `job_runs`.
