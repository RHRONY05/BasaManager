# Revision guide: active recall Q&A

> **Purpose:** test what you remember about how BasaManager works, and why it was built that way.
> **How to practice:** read the question, answer it out loud, then open the answer. If you missed it, follow the file path in the answer and read the code once.
> Every answer was checked against the code at the commit this guide was written. Paths are relative to the repo root.

There are 92 questions in 14 groups. For the longer explanations, read the matching page in the [Learning path](/learning-path).

---

## Part 1: Architecture

### Q1: Why is the repo a pnpm monorepo with `packages/shared` and `packages/domain`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** one repo, many packages, so the web, API and worker share one definition of the data and the money rules.
- **How it works:** `packages/shared` holds Zod schemas, error codes, `formatMoney` and Socket.io room names (`packages/shared/src/money.ts`, `packages/shared/src/realtime/rooms.ts`). `packages/domain` holds pure billing and maintenance functions with no I/O (`packages/domain/src/billing/index.ts`).
- **Why it matters:** web and API cannot drift apart on a contract, and the billing rules can be unit-tested without a database. See [ADR-001](/decisions/ADR-001-monorepo).

</details>

### Q2: What are the three running processes, and which one talks to the browser?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** web (static PWA), API (Express), worker (cron and delivery).
- **How it works:** the API (`apps/api/src/server.ts`) serves HTTP and Socket.io. The worker (`apps/worker/src/index.ts`) runs the cron jobs registered in `apps/worker/src/jobs/index.ts` and has no routes of its own. The web app is built by Vite and served as static files.
- **Why it matters:** slow work (PDFs, email, push) never blocks a request; it runs in the worker.

</details>

### Q3: What does the API do at startup before it opens a port, and why?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** fail fast.
- **How it works:** `bootstrap()` in `apps/api/src/server.ts` loads env (exits on a bad config), then runs `pingDb` and `pingRedis` with a 2000 ms timeout each. If either fails it logs fatal, disconnects and `process.exit(1)` before `server.listen`.
- **Why it matters:** a container that cannot reach its database dies at once, so Docker and the deploy health wait see the failure instead of serving 500s.

</details>

### Q4: How are the environment variables validated, and what is a rule that is checked across variables?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** one Zod schema for the whole config (`apps/api/src/config/env.ts`).
- **How it works:** `loadEnv()` parses `process.env`; types are coerced (for example `z.coerce.number()` for ports). A `superRefine`/refine rule rejects `PAYMENTS_MOCK=true` when `APP_ENV` is `staging` or `prod`.
- **Why it matters:** a typo or a dangerous combination stops the process at boot rather than breaking at 2 a.m.

</details>

### Q5: What is the layering inside an API module?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** routes, then controller, then service, then Prisma.
- **How it works:** for example `apps/api/src/modules/payments/payments.routes.ts` wires validation and middleware, `payments.controller.ts` handles req/res, and `payments.service.ts` holds the rules and runs `db.$tx`.
- **Why it matters:** rules live in one place, so a controller test and a service test each stay small.

</details>

### Q6: What shape does every API error have, and who produces it?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** `{ error: { code, message, details?, requestId } }`.
- **How it works:** services throw `ApiError` (`apps/api/src/lib/ApiError.ts`) with a code from `@bm/shared/errors`. `apps/api/src/middleware/errorHandler.ts` turns `ApiError`, `ZodError` (400 `VALIDATION_FAILED`) and 4xx body-parser errors into that shape; anything else is a 500 captured by Sentry.
- **Why it matters:** the web app can switch on `code`, and support can find the log line from `requestId`.

</details>

### Q7: Why is "now" an injectable `clock` instead of `new Date()`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** time is a dependency.
- **How it works:** `apps/api/src/lib/clock.ts` exports a `clock` object with `now()` and a setter, and `getDhakaDateString` (uses `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })`). Services and jobs call `clock.now()`.
- **Why it matters:** tests can jump to a due date or to the 1st of a month without waiting, and the "today" of a bill is always the Dhaka date.

</details>

### Q8: What is the point of `/api/health`, `/api/ready` and `/api/public-config`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** operational endpoints, mounted in `apps/api/src/modules/health/health.routes.ts`.
- **How it works:** health says the process is up; ready pings the database and Redis (1 s each, `health.controller.ts`); public-config gives the web app non-secret settings such as the VAPID public key.
- **Why it matters:** the deploy script waits for healthy containers and the smoke test (`tests/smoke.ts`) calls these to confirm the right release (`SMOKE_EXPECT_SHA`) is live.

</details>

---

## Part 2: Multi-tenancy and RLS

### Q9: How is one organisation's data kept away from another's, and why twice?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the service layer filters by `orgId`, and Postgres row-level security enforces it again.
- **How it works:** every org-owned table has `org_id` and an `org_isolation` policy (`apps/api/prisma/migrations/20261108000200_rls/migration.sql`). The API connects as `bm_app`, which is `NOBYPASSRLS` (`20261108000000_roles`).
- **Why it matters:** a forgotten `where: { orgId }` in a query still returns nothing, because the database itself refuses.

</details>

### Q10: What does `db.$tx(ctx, fn)` do as its first statement?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** it passes "who is asking" to Postgres.
- **How it works:** in `apps/api/src/config/db.ts` it opens an interactive transaction and runs `select set_config('app.org_id', …, true), set_config('app.user_id', …), set_config('app.role', …), set_config('app.is_admin', …)`. The `true` makes each setting local to the transaction.
- **Why it matters:** policies read `current_setting('app.org_id', true)`, so the filter disappears with the transaction and cannot leak to the next request on the same pooled connection.

</details>

### Q11: Why do the policies wrap settings in `nullif(current_setting(...), '')::uuid`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** an empty string would crash the cast.
- **How it works:** the header comment of the RLS migration explains that once a setting existed on a pooled connection, a later transaction without it reads `''`, and `''::uuid` raises `22P02`. `nullif` turns it into NULL, which compares as unknown, so "no context" means "no rows".
- **Why it matters:** a request with no tenant context sees nothing instead of erroring or, worse, seeing everything.

</details>

### Q12: What does `FORCE ROW LEVEL SECURITY` add over `ENABLE`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the table owner is subject to the policies too.
- **How it works:** the migration runs both `ENABLE` and `FORCE` for each org table.
- **Why it matters:** it protects against a non-superuser owner role bypassing the rules. (The comment notes `bm_owner` is a superuser in the containers, which bypasses RLS anyway.)

</details>

### Q13: What happens if code queries an org-owned model outside `db.$tx`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the tenant extension throws `TenantContextMissing`.
- **How it works:** `TENANT_MODELS` is derived from the generated Prisma client (every model with an `orgId` field plus `Organization`), so the list cannot drift from the schema. Nested `include`/`where` that reach a tenant model are caught too.
- **Why it matters:** a missing context is a loud bug in development, not a silent empty list in production.

</details>

### Q14: Why do `notifications` and `outbox` not use the normal `org_isolation` policy?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** they are not plain tenant rows.
- **How it works:** `notifications` has an `own_rows` policy by `user_id` (a user's bell follows them across organisations). The RLS migration notes that a permissive `org_isolation` would be OR-ed in and show every member's notifications to the whole org. `outbox` lets `bm_app` only `INSERT` (policy `app_insert`); the worker role `bm_worker` is `BYPASSRLS` and reads and updates it.
- **Why it matters:** the web app can create a delivery request but can never read other people's queued messages.

</details>

### Q15: How are caretakers kept away from tenant documents?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a `RESTRICTIVE` policy, AND-ed with the org policy.
- **How it works:** `no_caretaker` on `documents` and `no_caretaker_documents` on `files` (kind `document`) check `app.role <> 'caretaker'` in the RLS migration.
- **Why it matters:** even a download service that forgets the role check cannot hand out a National ID scan to a caretaker.

</details>

### Q16: The IPN arrives with no logged-in user and no org. How does the code find the payment intent?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a narrow, privileged lookup function.
- **How it works:** `handleIpn` in `apps/api/src/modules/payments/sslcommerz.service.ts` calls `app_find_payment_intent_by_tran_id(tranId)` (a SQL function, created in `20261108000600_payment_intents_lookup`) to find the row across organisations, then does all writes in `$tx` with that intent's `orgId`.
- **Why it matters:** RLS stays on for every table; only one tiny read bypasses the org filter, and it returns one row by an unguessable transaction id.

</details>

### Q17: Which Postgres roles exist and what is each for?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** least privilege per process.
- **How it works:** `bm_app` (`NOBYPASSRLS`) for the API, `bm_worker` (`BYPASSRLS`) for the worker, `bm_readonly` (`NOBYPASSRLS`) for reads, and `bm_owner` for migrations (see `apps/api/prisma/migrations/20261108000000_roles` and `infra/postgres/init/01-roles.sql`). The worker picks `DATABASE_WORKER_URL` in `apps/worker/src/index.ts`.
- **Why it matters:** if the API is compromised it still cannot read the outbox or other orgs without a context.

</details>

### Q18: How is the isolation proven, not just claimed?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** an end-to-end isolation spec.
- **How it works:** `tests/e2e/isolation.spec.ts` has a landlord of org B pasting org A URLs, a tenant of lease A pasting lease B URLs, and a caretaker of building 1 pasting building 2 URLs; each expects not-found and no data, in the UI and the API.
- **Why it matters:** it covers the three boundaries (org, lease, building) the product promises.

</details>

---

## Part 3: Authentication and authorization

### Q19: Which password hash is used, and what happens when the email does not exist at login?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** argon2id, with a timing-balanced failure.
- **How it works:** `apps/api/src/lib/passwords.ts` hashes with `argon2.argon2id`, `memoryCost: 19456`, `timeCost: 2`. In `auth.service.ts` `login`, an unknown email still runs `verifyPassword` against a dummy argon2 hash before returning `INVALID_CREDENTIALS`.
- **Why it matters:** response time does not tell an attacker which emails have accounts.

</details>

### Q20: What are the two tokens, and where do they live?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a short-lived JWT plus a long-lived opaque refresh token, both in cookies.
- **How it works:** access: HS256 JWT, 15 minutes (`signAccessToken`, `ttlSeconds = 900` in `apps/api/src/lib/tokens.ts`), cookie `bm_at`, `httpOnly`, `SameSite=Lax`. Refresh: 32 random bytes, only its SHA-256 is stored in `sessions.token_hash`, cookie `bm_rt`, `SameSite=Strict`, `path: '/api/auth'`, 30 days (`apps/api/src/lib/cookies.ts`).
- **Why it matters:** JavaScript cannot read either token, and the refresh cookie is sent only to the auth routes.

</details>

### Q21: How does CSRF protection work for a cookie-based API?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** an Origin check plus a double-submit token.
- **How it works:** `apps/api/src/middleware/csrf.ts`: for unsafe methods, `Origin` must equal `APP_URL`; if auth or CSRF cookies exist, header `X-CSRF-Token` must equal the readable cookie `bm_csrf`. The SSLCommerz IPN, return and mock-complete paths are exempt because the gateway cannot send those.
- **Why it matters:** another site can make the browser send cookies but cannot read `bm_csrf` or forge `Origin`.

</details>

### Q22: What is refresh-token reuse detection, and what does it do?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a rotated token that comes back means it was copied.
- **How it works:** each refresh creates a child session in the same `familyId` and sets `rotated_at` on the parent. If a token with `rotatedAt !== null` is presented, `refresh` in `auth.service.ts` sets `revokedAt` (reason `reuse`) on every live session of the family, emits `session:revoked` to that family's sockets, and queues a security alert.
- **Why it matters:** a thief and the real user cannot both keep a session; the stolen chain dies.

</details>

### Q23: Two browser tabs refresh at the same moment. Why does only one win without a false alarm?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** an atomic conditional update plus a client lock.
- **How it works:** the server runs `update sessions set rotated_at = … where id = … and rotated_at is null and revoked_at is null returning id` inside a transaction; exactly one caller gets a row. On the client, `apps/web/src/lib/api/client.ts` wraps the refresh in `navigator.locks.request('bm-refresh', …)`.
- **Why it matters:** the lock stops normal tabs from racing; the SQL guard stops any race that gets through from creating two children.

</details>

### Q24: How does the account lockout work?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a failure counter that locks after repeated misses.
- **How it works:** `apps/api/src/modules/auth/auth.helpers.ts` sets `LOCK_AFTER_FAILURES = 5` and `LOCK_MINUTES = 15`, and does the increment in one row-locked SQL `update … returning`, so parallel wrong guesses are serialised and exactly one reaches the fifth failure. A locked or password-less account still pays the argon2 cost before answering `INVALID_CREDENTIALS`. The same check protects change-password and delete-account (`users.service.ts` calls `verifyUserPasswordWithLockout`).
- **Why it matters:** a stolen session cannot be used to guess the password through the other endpoints.

</details>

### Q25: How does Google sign-in protect against forged callbacks?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** `state` plus PKCE, held in an encrypted cookie.
- **How it works:** `apps/api/src/modules/auth/google.ts` builds the URL with `createAuthorizationURL(state, codeVerifier, …)` (the `arctic` library) and keeps both values in a cookie encrypted with a key derived by `hkdfSync` from the server secret.
- **Why it matters:** the callback must present the same state and the code can only be redeemed with the matching verifier.

</details>

### Q26: How does a request get from a cookie to "this user in this org with this role"?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** two middlewares.
- **How it works:** `createRequireUser` (`middleware/auth.ts`) verifies the JWT, loads the session (rejects revoked) and the user (rejects deleted). `createRequireMembership` (`middleware/org.ts`) reads the `X-Org-Id` header, validates it as a UUID, finds an active membership and builds `req.tenantCtx` used by `db.$tx`.
- **Why it matters:** the role is never taken from the request body, only from a membership row.

</details>

### Q27: Why are some actions gated by `requireVerifiedEmail`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** an unverified account cannot make the app email other people.
- **How it works:** `requireVerifiedEmail` in `middleware/auth.ts` returns 403 `EMAIL_NOT_VERIFIED` on creating buildings, leases with tenant invites, resending tenant invites and staff invites. Reading stays open.
- **Why it matters:** it stops throw-away signups from using the platform to send mail.

</details>

### Q28: Invite tokens and refresh tokens: what is stored in the database?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** only hashes.
- **How it works:** both call `sha256(token)` before lookup or storage (`invites.service.ts`, `auth.service.ts`).
- **Why it matters:** a database leak does not hand out working links or sessions.

</details>

---

## Part 4: Billing

### Q29: Why is all money stored as integer poisha?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** no floating point in money.
- **How it works:** amounts are `BigInt` columns (`apps/api/prisma/schema.prisma`, for example `amountPoisha BigInt`); 100 poisha = 1 taka. `formatMoney` (`packages/shared/src/money.ts`) formats with `en-IN` grouping. See [ADR-004](/decisions/ADR-004-money-in-poisha-and-pure-domain).
- **Why it matters:** `0.1 + 0.2` style errors cannot creep into a bill total.

</details>

### Q30: How is a late fee calculated, and when can it apply?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** `computeLateFee` in `packages/domain/src/billing/index.ts`.
- **How it works:** returns 0 if the fee was already applied, balance is 0, type is `none`, or today is on or before `dueDate + graceDays`. `flat` returns the stored amount; `percent` uses basis points with integer math: `Math.round(balance * bp / 1_000_000) * 100`.
- **Why it matters:** once per bill, never compounding, and whole taka only.

</details>

### Q31: What is the proration rule for a lease that starts or ends mid-month?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** days lived over days in the month.
- **How it works:** move-in on day `d`: `(D - d + 1) / D`; move-out on day `e`: `e / D` (`prorationFactor` in the domain package; rules in `.agent/07-BILLING.md` Rule 2). The result is rounded with `roundTaka` (`Math.round(poisha / 100) * 100`).
- **Why it matters:** the tenant pays only for the days lived, and the rounding is the same everywhere.

</details>

### Q32: How is a payment spread over bills?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** oldest unpaid bill first; leftover becomes credit.
- **How it works:** `processPaymentAllocationAndReceipt` (`apps/api/src/modules/payments/allocation.ts`) selects the lease's `issued`/`partially_paid` bills `ORDER BY period_month ASC FOR UPDATE`, calls the pure `allocatePayment`, writes `payment_allocations`, and records any overpayment as a credit entry.
- **Why it matters:** the same function is used by manual confirmation and by the IPN, so both behave identically.

</details>

### Q33: Why must two jobs generating bills for the same month never create two bills?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** idempotency enforced by the database.
- **How it works:** `Bill` has `@@unique([orgId, leaseId, periodMonth])` in `schema.prisma`; generation also checks for an existing bill first (`billing.service.ts`), and the job holds a Redis lock (`apps/worker/src/jobs/generateBills.ts` uses `withJobLock`).
- **Why it matters:** a double cron run, a retry, or two servers still produce exactly one bill per lease per month.

</details>

### Q34: What is the lock order and why does it exist?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** lease first, then bills.
- **How it works:** payment confirmation, voids, adjustments, late-fee waivers, reading entry, the late-fee job and move-out all run `SELECT … FROM leases … FOR UPDATE` before locking bill rows (see `docs/concepts/transactions-and-locking.md`; code in `payments.service.ts`, `moveout.service.ts`, `applyLateFees.ts`). Goal 3 found one place locking bill then lease (issue #29).
- **Why it matters:** if two transactions take the same locks in opposite orders Postgres deadlocks (`40P01`); one global order makes that impossible.

</details>

### Q35: Can a landlord waive a late fee the tenant already paid?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** no, it returns 409.
- **How it works:** `.agent/07-BILLING.md` Rule 4: waiving sets the line to 0 and is rejected when `newTotal < paid_poisha`, with "Cannot waive late fee that has already been paid".
- **Why it matters:** a bill's paid amount can never exceed its total, which keeps the money invariant true.

</details>

### Q36: How is a bill "overdue" decided, and which date is used?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** derived, never stored, using the Dhaka date.
- **How it works:** overdue means status `issued`/`partially_paid` and today greater than `due_date`; "today" comes from `getDhakaDateString` in `apps/api/src/lib/clock.ts`. Issue #56 fixed a place that used the UTC date, which disagreed with the dashboards between 00:00 and 06:00 Dhaka.
- **Why it matters:** the list, the dashboard and the late-fee job must agree on what "late" means.

</details>

### Q37: A lease is on notice. Is it still billed?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** yes, until it is ended.
- **How it works:** Rule 1 in `.agent/07-BILLING.md`: generation covers `active` or `notice` leases, and the last month is prorated to `end_date`. Issue #52 fixed code that only looked at `active`.
- **Why it matters:** giving notice must not stop rent and meter charges.

</details>

### Q38: How is electricity computed?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** `units * rate`, with guarded readings.
- **How it works:** `electricityCharge` in the domain package; a reading lower than the previous is rejected unless flagged as a replaced meter (Rule 3). The first bill of a lease uses the move-in reading as `prev` (issue #28 fixed charging a new tenant for the previous tenant's units). Meter readings are unique per `[orgId, unitId, periodMonth]` (`schema.prisma`).
- **Why it matters:** the tenant pays only their own consumption.

</details>

---

## Part 5: Payments and the IPN

### Q39: Why is the browser return from SSLCommerz not trusted?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the redirect is just a page visit.
- **How it works:** `handleReturn` in `sslcommerz.service.ts` only builds a redirect to `/pay/result?tran=…`; it never touches `payment_intents` or money. The tenant's page then polls `getIntent`.
- **Why it matters:** anyone can type a success URL; only a server-to-server confirmation can move money.

</details>

### Q40: What exactly does the IPN handler verify before confirming?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** it re-asks SSLCommerz, then compares.
- **How it works:** in `handleIpn`: look up the intent; ignore if no `val_id` or the form says FAILED/CANCELLED; call the validation API with `val_id`; ignore if the returned `tran_id` differs; require status `VALID`/`VALIDATED`; require currency BDT and the amount in poisha to equal the intent's; only then `confirmIntentAndAllocate`.
- **Why it matters:** a forged POST to the IPN URL cannot create a payment.

</details>

### Q41: What happens if the validated amount differs from the intent?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the intent becomes `flagged`.
- **How it works:** the handler logs, calls `captureError`, and updates the intent with `status: 'flagged'` (only where it is still `initiated`).
- **Why it matters:** staff see it on the admin health screen; no payment is recorded. A flagged intent is final: later IPNs return `flagged` without validating.

</details>

### Q42: The IPN is delivered twice at the same time. How is the payment recorded once?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a row lock plus status checks.
- **How it works:** `confirmIntentAndAllocate` runs `SELECT … FROM payment_intents WHERE id = … FOR UPDATE` and returns `noop` if the status is already `confirmed`; `handleIpn` also answers `already_confirmed` early.
- **Why it matters:** the second delivery waits for the first, sees `confirmed`, and does nothing.

</details>

### Q43: What if the IPN never arrives?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a re-check job.
- **How it works:** `recheckPaymentIntents` runs every 10 minutes (`*/10 * * * *`) and calls `SslcommerzService.recheckPaymentIntents` (default `cutoffMinutes` 30) for intents still `initiated`, asking SSLCommerz by transaction id. Intents still unresolved after 24 hours are set to `expired` (`sslcommerz.service.ts`).
- **Why it matters:** a lost webhook does not leave a paid tenant looking unpaid.

</details>

### Q44: What does `initPayment` do outside the database transaction, and why?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** never hold a DB transaction across a network call.
- **How it works:** a short `$tx` validates the lease and the amount (between ৳100 and open dues plus one month's rent); the gateway init call happens outside; a second short `$tx` stores the `initiated` intent. The `tran_id` is `BM-<ms>-<random hex>`.
- **Why it matters:** a slow gateway cannot pin a connection or hold locks.

</details>

### Q45: How is a receipt number made gapless and unique?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a counter row updated inside the payment transaction.
- **How it works:** `INSERT INTO receipt_counters … ON CONFLICT (org_id, year) DO UPDATE SET last_seq = last_seq + 1 RETURNING last_seq`; the number is `BM-<Dhaka year>-<6 digits>` (`allocation.ts`).
- **Why it matters:** if the payment transaction rolls back, the counter increment rolls back with it, so no number is skipped.

</details>

### Q46: What happens to a payment that arrives after a lease has ended?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** it is flagged, not recorded.
- **How it works:** Rule 8.6 in `.agent/07-BILLING.md` (issue #53): on `ended` leases staff cannot record or confirm payments (409); an IPN that cannot be taken marks the intent `flagged` and queues a `payment.flagged` message telling the landlord to refund it in SSLCommerz.
- **Why it matters:** no invisible credit on a closed lease.

</details>

### Q47: How do developers and tests run payments without calling SSLCommerz?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a mock gateway behind a flag.
- **How it works:** `PAYMENTS_MOCK=true` makes the client mock (`SslcommerzClient` option `isMock`); `payments.routes.ts` serves a mock checkout form posting to `/api/payments/sslcommerz/mock-complete`. The env schema forbids the flag in staging and prod.
- **Why it matters:** e2e tests (`tests/e2e/pay-online.spec.ts`) are deterministic and a mock can never be enabled in a real environment.

</details>

---

## Part 6: Move-out and settlement

### Q48: What is the settlement formula?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** `deposit - unpaid dues (incl. prorated final bill) + credit`.
- **How it works:** `computeMoveOutSettlement` in the domain package; Rule 7 in `.agent/07-BILLING.md`. Positive means refund; negative means the tenant owes and the lease becomes `ended_with_dues`.
- **Why it matters:** the landlord sees the exact refund before pressing End lease (the preview shows the same numbers).

</details>

### Q49: How is the deposit split?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** applied to dues first.
- **How it works:** `applied = max(0, min(deposit held, total dues))`, `refunded = held - applied`, recorded as deposit entries `applied_to_dues` and `refunded` (Rule 7).
- **Why it matters:** the deposit pays the dues before any cash goes back.

</details>

### Q50: What if the move-out month's bill is already issued or paid?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** adjust, never recreate.
- **How it works:** negative `Move-out proration: <name>` adjustment lines reduce the issued bill; if the tenant overpaid, the excess becomes lease credit and is refunded (Rule 7, example 7b; code in `apps/api/src/modules/leases/moveout.service.ts`, `writeFinalBill`).
- **Why it matters:** bill history stays intact and totals never go below zero.

</details>

### Q51: What happens inside the single "end lease" transaction?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** everything or nothing.
- **How it works:** `endLease` locks the lease first, writes the final bill, deposit and credit entries, settles bills, sets the lease status, sets tenant memberships to `removed` when they have no other live lease, and creates outbox rows `lease.ended` and `pdf.render` (`kind: 'settlement'`). After commit, sockets leave building rooms (`leaveBuildingRooms`).
- **Why it matters:** a crash cannot leave a half-ended lease with a refund recorded but no status.

</details>

### Q52: Why can a lease not be ended while a claim or an online payment is pending?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** money in flight would be lost.
- **How it works:** Rule 8.6: end and preview return 409 "Resolve pending payment claims and online payments first" while a `pending_claim` payment or an `initiated` intent exists (issue #53).
- **Why it matters:** the settlement is final, so it must count every payment that is about to land.

</details>

### Q53: How does a lease go from `ended_with_dues` to `ended`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** when the open balance reaches 0.
- **How it works:** `closeClearedEndedLease` is called after allocation (`allocation.ts`) and, since issue #54, after adjustments, late-fee waivers and voids too.
- **Why it matters:** the lease status reflects reality whichever way the dues were cleared.

</details>

---

## Part 7: Files

### Q54: How does the server decide what kind of file an upload is?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** magic bytes, not the filename or declared type.
- **How it works:** `detectMime` in `apps/api/src/modules/files/files.service.ts` accepts only JPEG, PNG, WebP and PDF by content; a declared mimetype that does not match the detected one is rejected; maximum size 5 MB.
- **Why it matters:** a renamed `.exe` cannot pass as a photo.

</details>

### Q55: What does image processing do and why is it serialised?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** re-encode with `sharp` through one queue.
- **How it works:** `processImage` auto-rotates, resizes to at most 2000 px, strips EXIF by re-encoding, and makes a 400 px thumbnail. Inputs above `MAX_INPUT_PIXELS` (40,000,000) are refused. `withImageLock` runs one image job at a time with a 20 s libvips timeout.
- **Why it matters:** GPS data in phone photos is removed, and a burst of big uploads cannot exhaust memory.

</details>

### Q56: How does a user download a private file?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** permission check, then an expiring URL.
- **How it works:** `GET /files/:id/url` checks access, then asks the storage driver for a URL with `expiresInSeconds: 300` (`files.service.ts`). Cloudinary: `private_download_url` for assets uploaded as `type: 'authenticated'` (`config/storage/index.ts`). Local driver: an HMAC-SHA256 signature over `fileId:expMs[:variant]`, compared with `timingSafeEqual`.
- **Why it matters:** a leaked link stops working after 5 minutes, and no file is ever public.

</details>

### Q57: What cleans up files that were uploaded but never attached?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the retention job.
- **How it works:** `apps/worker/src/jobs/retention.ts` (daily 03:30) deletes unattached document/photo/proof uploads older than 24 h, deletes documents 365 days after a lease ended, retries storage deletes for tombstoned `files` rows, and prunes old outbox rows (done, over 30 days), sessions and tokens.
- **Why it matters:** storage cannot be filled with abandoned uploads (issue #37).

</details>

---

## Part 8: PDFs and the worker

### Q58: Which pieces make a PDF, and where does it run?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** HTML template, headless Chromium, stored as a file.
- **How it works:** `apps/worker/src/pdf/pdf.service.ts` calls `page.setContent(html)` then `page.pdf({ format: 'A4', printBackground: true })`; templates are `receipt.template.ts`, `statement.template.ts`, `settlement.template.ts`. See [ADR-009](/decisions/ADR-009-pdf-puppeteer-in-worker).
- **Why it matters:** PDFs are made in the worker so a heavy render never slows a request.

</details>

### Q59: Chrome runs with `--no-sandbox`. Why is that acceptable here?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** it only renders HTML the app built itself.
- **How it works:** `apps/worker/src/pdf/launchOptions.ts` documents it: templates are escaped, JavaScript is disabled, request interception blocks remote loads, and the container runs as the non-root `node` user. `PDF_BROWSER_ARGS` can replace the flags.
- **Why it matters:** never point this browser at user-supplied URLs; that would make the missing sandbox dangerous.

</details>

### Q60: How are receipt PDFs and statement/settlement PDFs triggered differently?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a polling job versus an outbox row.
- **How it works:** `renderReceipts` runs every minute (`* * * * *`). Statements and settlements are requested by outbox rows of type `pdf.render` (`moveout.service.ts` writes one), consumed by `renderStatements` (every minute); `deliverOutbox` excludes `pdf.render` (`type <> 'pdf.render'`).
- **Why it matters:** while a statement is not ready the file URL answers `202 { status: 'rendering' }` (PROGRESS, V14 decisions) instead of an error.

</details>

### Q61: How do two worker instances avoid running the same cron job twice?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a Redis lock with a token, and DB constraints behind it.
- **How it works:** `withJobLock` (`apps/worker/src/lib/jobLock.ts`) does `SET lock:job:<name> <token> NX PX <ttl>` and releases with a Lua script that deletes the key only if the token matches. Schedules run in `Asia/Dhaka` (`boot.ts`).
- **Why it matters:** the token check stops a slow job from deleting a newer holder's lock after its own expired.

</details>

### Q62: How does CI prove the worker image can really draw a PDF?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a smoke script in the `images` job.
- **How it works:** `.github/workflows/ci.yml` runs `bash infra/scripts/worker-pdf-smoke.sh bm-worker:ci` ("Chromium + Bengali font, as the non-root user"). The worker image sets `PUPPETEER_EXECUTABLE_PATH` to the system Chromium (`launchOptions.ts` comment).
- **Why it matters:** the last bug before V17 (#58) was a worker image with no Chromium; this check makes it fail in CI.

</details>

---

## Part 9: Real-time

### Q63: How is a Socket.io connection authenticated?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the same cookie, plus a session check.
- **How it works:** `attachRealtime` in `apps/api/src/realtime/io.ts` reads `bm_at` from the handshake cookie header, verifies the JWT, then loads the session and rejects revoked ones. In staging and prod the handshake `Origin` must match `APP_URL` (issue #42).
- **Why it matters:** without the Origin check another subdomain could reuse the `SameSite=Lax` cookie.

</details>

### Q64: What are the room types, and who may join which?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** rooms scope who hears an event.
- **How it works:** `packages/shared/src/realtime/rooms.ts` defines `user:`, `org:`, `org:<id>:landlord`, `building:`, `building:<id>:staff`, `request:`. Staff rooms are joined only by the server at connect (`joinStaffRooms`); clients may `room:join` only `building` or `request` rooms, and `canJoinRoom` checks membership, assignment or lease. Suspended orgs get no rooms.
- **Why it matters:** issue #36 was events leaking other users' ids because the client filtered; now the server decides.

</details>

### Q65: The worker has no Socket.io server. How can it push a live update?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the Redis emitter.
- **How it works:** `apps/worker/src/lib/socketEmitter.ts` uses `@socket.io/redis-emitter`; the API's server uses the Redis adapter, so an event published to Redis reaches sockets on the API. Targets are passed in one `to([...])` call so a socket in several rooms gets one copy.
- **Why it matters:** worker-driven events (notifications, auto-close) show live without the worker owning connections.

</details>

### Q66: What happens to open sockets when a user is signed out everywhere or a caretaker is unassigned?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the server evicts them.
- **How it works:** `emitSessionRevoked` in `realtime/emit.ts` emits `session:revoked` and calls `disconnectSockets(true)` for the family or user room; `leaveBuildingRooms` and `updateCaretakerBuildingRooms` remove sockets from building and request rooms.
- **Why it matters:** access removed in the database also stops live data at once (issue #40).

</details>

---

## Part 10: Notifications and the outbox

### Q67: Why an outbox table instead of sending the email in the request?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** write the intent in the same transaction as the change.
- **How it works:** services call `tx.outboxMessage.createMany(...)` inside the same `$tx` as the business write (for example `allocation.ts` for `payment.confirmed`, `moveout.service.ts` for `lease.ended`). The worker delivers later.
- **Why it matters:** if the payment commits, the message exists; if it rolls back, the message never existed. No lost or ghost emails.

</details>

### Q68: How does the worker claim outbox rows safely, and how does it retry?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** `FOR UPDATE SKIP LOCKED` with attempts and backoff.
- **How it works:** `apps/worker/src/jobs/deliverOutbox.ts` (every 15 s) claims up to 50 pending rows by `next_attempt_at`; `MAX_OUTBOX_ATTEMPTS = 5`; backoff `[1 min, 5 min, 30 min, 2 h, 12 h]`; rows stuck in `processing` for more than 5 minutes are recovered and the lost attempt counted.
- **Why it matters:** two workers never take the same row, and a crash mid-delivery does not lose or loop forever.

</details>

### Q69: Reminders run daily. Why does a second run not send duplicates?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a partial unique index on `dedupeKey`.
- **How it works:** migration `20261204000100_outbox_reminder_dedupe` creates `outbox_reminder_dedupe` on `((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey'`; `issueReminders` inserts with conflict-skip.
- **Why it matters:** re-running a job is safe by construction.

</details>

### Q70: A push fails for one device. Are the email and in-app notification affected?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** per-channel, per-recipient isolation.
- **How it works:** the V11 blocker was exactly this: one recipient's push failure resent everyone's email. The fix made delivery resumable per recipient with a checkpoint (PROGRESS, V11 review). A push response of 404 or 410 deletes that subscription (`deliverOutbox.ts`); other errors are logged without the endpoint or keys. Timeouts: SMTP 20 s, push 10 s.
- **Why it matters:** one bad browser cannot make a landlord receive duplicate emails.

</details>

### Q71: How does Web Push work in this app?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** VAPID keys, a subscription, and a service worker.
- **How it works:** the browser calls `pushManager.subscribe({ applicationServerKey })` (`apps/web/src/lib/push.ts`); the worker sends with `webpush.setVapidDetails` and `sendNotification` (`deliverOutbox.ts`); `apps/web/src/sw.ts` shows the notification and, on click, only opens a same-origin link (`sanitizeSameOriginPath`). See [Web Push from zero](/concepts/web-push-from-zero).
- **Why it matters:** push works with the tab closed, and a crafted payload cannot send the user to another site.

</details>

---

## Part 11: PWA and the web app

### Q72: What does the service worker cache, and what does it never touch?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the app shell only.
- **How it works:** `sw.ts` precaches the build manifest (`PRECACHE_NAME = 'bm-precache-v1'`) and serves those files cache-first; non-GET, other origins, `/api/` and `/socket.io` are skipped; a failed navigation falls back to the cached `index.html`.
- **Why it matters:** money and tenant data are never served from a stale cache.

</details>

### Q73: Why does the precache lookup use `ignoreVary: true`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a real bug found by the V16 PWA spec.
- **How it works:** the static server answers `Vary: Origin`, and a module script request carries an Origin the stored copy lacked, so a strict match missed and the shell broke offline (comment in `sw.ts`).
- **Why it matters:** an offline test (`tests/e2e/pwa.spec.ts`) catches what manual clicking would not.

</details>

### Q74: Old hashed assets used to pile up in the cache. How is that handled?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** prune on activate (issue #57).
- **How it works:** `prunePrecache` in `sw.ts` deletes every entry that is not in the current manifest.
- **Why it matters:** each deploy has new content-hashed file names; without pruning storage grows forever.

</details>

### Q75: What happens to buttons while the browser is offline?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** no offline writes.
- **How it works:** `OfflineWriteLock` (`apps/web/src/components/ui/OfflineWriteLock.tsx`) disables submit buttons and `data-writes` buttons while offline and re-enables only those it disabled. A lint script, `check-data-writes`, is part of `pnpm lint`.
- **Why it matters:** a payment claim cannot be lost by pressing a button with no network.

</details>

### Q76: How does TanStack Query treat errors and retries?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** cache for 30 s, retry only non-client errors.
- **How it works:** `apps/web/src/lib/api/queryClient.ts`: `staleTime: 30_000`, `gcTime: 5 * 60_000`, no retry on 4xx, at most 2 retries otherwise, mutations never retry. The client (`client.ts`) on a 401 runs one single-flight refresh and retries once.
- **Why it matters:** a payment request is never silently sent twice by the library.

</details>

---

## Part 12: Testing

### Q77: What are the test layers and how do you run each?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** unit, integration, e2e, load, plus checks.
- **How it works:** `pnpm test` (Vitest unit), `pnpm test:int` (Vitest on a real Postgres, `vitest.int.config.ts`), `pnpm test:e2e` (Playwright, projects `desktop` and `mobile`), `pnpm test:load` (k6 `tests/load/smoke.js`), `pnpm lint` also runs token, i18n-key and data-writes checks.
- **Why it matters:** each layer catches a different class of bug; RLS and locking bugs only show against a real database.

</details>

### Q78: What coverage thresholds does the project enforce?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** strictest where money lives.
- **How it works:** `vitest.config.ts`: `packages/domain/src/**` lines 95 and branches 95; `apps/api/src/**` lines 80. CI runs `pnpm test:cov`. V15's CI failed once on unit coverage below 80% (METRICS).
- **Why it matters:** the billing rules cannot be changed without tests that exercise nearly every branch.

</details>

### Q79: Why were the tests written before the code for critical features?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a separate test-designer agent writes failing tests first.
- **How it works:** METRICS shows 88 tests first for V12, 48 for V13, 79 for V14, and move-out tests for V15; the builder is then asked to make them pass (the lead reviews any change to a test).
- **Why it matters:** the builder cannot grade its own homework; V15's builder tried to satisfy a test by regressing the Goal 4 room fix, and the lead caught it.

</details>

### Q80: How do e2e tests avoid depending on real services?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** every external service is local or mocked.
- **How it works:** `infra/compose.test.yml` starts Postgres, Redis and Mailpit; storage uses the local driver; payments use `PAYMENTS_MOCK`; time can be moved with the clock.
- **Why it matters:** tests never send real email or call Cloudinary or SSLCommerz.

</details>

### Q81: What does the layout audit and the `@visual` suite do?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** automated UI geometry and screenshot checks.
- **How it works:** `tests/helpers/layout-audit.ts` and `tests/e2e/layout.spec.ts` check overflow and wrapped labels at phone widths with stress content (`tests/fixtures/stress.ts`). `tests/e2e/visual.spec.ts` holds screenshot baselines made in the Playwright Docker image; per PROGRESS it is not yet in default CI.
- **Why it matters:** mobile layout bugs are the classic agent-made bug; a script finds them.

</details>

---

## Part 13: CI/CD

### Q82: What must pass before a PR can merge?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the jobs in `.github/workflows/ci.yml`.
- **How it works:** `lint-typecheck`, `unit` (with coverage), `integration` (Postgres 17, Redis, Mailpit; migrations from zero plus a schema-drift check), `e2e` (aggregating three `e2e-shard` jobs), `images` (build api and worker, PDF smoke, `prisma migrate deploy` in the image), `docs` (`pnpm docs:check`), `security` (`pnpm audit --prod --audit-level high`, gitleaks, CodeQL). A new push cancels the older run (`concurrency`).
- **Why it matters:** the required check is the job named `e2e`, so the shard count can change without editing branch protection.

</details>

### Q83: How does a change reach staging and then production?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** main to staging; a tag to prod.
- **How it works:** `.github/workflows/deploy.yml`: a push to `main` deploys staging; a `v*` tag deploys prod only if staging already ran that SHA successfully. Images are tagged by commit SHA and the build step skips an image that already exists.
- **Why it matters:** production only ever runs code that was proven on staging.

</details>

### Q84: What happens when a deploy or smoke test fails?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** automatic rollback.
- **How it works:** the deploy job runs `tests/smoke.ts` against the URL (expecting the SHA and environment); on failure it runs `rollback.sh`, which redeploys the previous release's images, then smoke-tests the previous SHA. Rollback is safe because schema changes are expand-then-contract, so an older image works with a newer schema (comment in `rollback.sh`).
- **Why it matters:** a broken release does not stay up.

</details>

### Q85: What does `deploy.sh` do, in order?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** a guarded sequence.
- **How it works:** header of `infra/scripts/deploy.sh`: lock, pull images, start Postgres and Redis, re-apply DB roles, pre-deploy dump, migrate (`compose run --rm -T migrate`), start api/worker/web and `--wait` until healthy, record state. Any failure exits non-zero.
- **Why it matters:** there is a fresh backup before every migration.

</details>

---

## Part 14: Operations

### Q86: How are backups made, and how do you know they work?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** nightly dump plus a weekly restore drill.
- **How it works:** `infra/scripts/backup.sh` runs `pg_dump -Fc` inside the Postgres container and uploads to Azure Blob Storage; a lifecycle rule deletes blobs after 30 days. `.github/workflows/weekly.yml` runs `infra/scripts/restore.sh staging latest` every Monday at 04:00 Dhaka (Sunday 22:00 UTC) into a throwaway database, and a weekly `pnpm audit`.
- **Why it matters:** a backup you never restored is a hope, not a backup.

</details>

### Q87: What does Caddy do for the app?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** reverse proxy with TLS and headers.
- **How it works:** `infra/caddy/Caddyfile` adds HSTS, `nosniff`, `X-Frame-Options: DENY`, a referrer policy, a permissions policy, removes the `Server` header, compresses with zstd/gzip and proxies `/api/*` and `/socket.io/*` to the api container (everything else to the web container), replacing `X-Forwarded-For` with the real client IP (`CF-Connecting-IP` behind Cloudflare in prod; the TCP peer on staging).
- **Why it matters:** rate limits and logs see the true client address, which a visitor cannot spoof.

</details>

### Q88: Why are the Docker images multi-stage and run as `node`?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** small runtime, least privilege.
- **How it works:** `infra/docker/api.Dockerfile` and `worker.Dockerfile` have a `build` stage and a `runtime` stage that copies `/out`, pin the Node 22 base image by digest, and end with `USER node`.
- **Why it matters:** build tools are not shipped, the base cannot change under you, and a compromise is not root.

</details>

### Q89: What is redacted from logs, and how do you trace one request?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** structured Pino logs with a shared redaction list.
- **How it works:** `apps/api/src/lib/logger.ts` builds the logger with `REDACT_PATHS` and censor `[REDACTED]`; the API and worker use the same factory. Every request has an id (`requestId` middleware) that is also in the error body. See [Reading logs and Sentry](/operations/reading-logs-and-sentry).
- **Why it matters:** secrets stay out of logs, and a user's error id leads straight to the log line.

</details>

### Q90: How is Sentry configured for privacy?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** errors only, scrubbed.
- **How it works:** `apps/api/src/config/sentry.ts`: no DSN means no init; bodies are not collected (`httpBodies: []`); `beforeSend: scrubEvent`; `tracesSampleRate: 0`; releases are tagged with the git SHA from the deploy workflow.
- **Why it matters:** an error report cannot leak a tenant's data or a password.

</details>

### Q91: What happens to a user's data when they delete their account?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** anonymise, do not delete the row.
- **How it works:** `deleteAccount` in `apps/api/src/modules/users/users.service.ts`: checks the password with lockout, refuses landlords who own an organisation (`LANDLORD_MUST_TRANSFER`), locks the user row `FOR UPDATE`, deletes their documents and sole-tenant ID scans, marks memberships `removed`, deletes sessions, OAuth links, push subscriptions, preferences and tokens, and rewrites the user to `deleted+<id>@invalid`, `Former user #…`, no phone, no password, `deletedAt` set. Stored objects are deleted after the commit; failures leave a tombstone for the retention job.
- **Why it matters:** bills and payments keep their foreign keys, but nothing personal remains.

</details>

### Q92: What would you check first if staging shows "payment succeeded but no receipt PDF"?

<details>
<summary><b>View Answer</b></summary>

- **Core concept:** the chain is payment, receipt row, `renderReceipts` job, storage.
- **How it works:** the receipt row is written in the payment transaction (`allocation.ts`); `renderReceipts` (`apps/worker/src/jobs/renderReceipts.ts`) runs every minute and launches Chromium with `pdfLaunchOptions`. Check the worker logs (Sentry and Pino) for a launch error or a missing Chromium (`PUPPETEER_EXECUTABLE_PATH`), as in PR #58.
- **Why it matters:** the payment is already safe; only the document is late, and the job retries on its next minute.

</details>
