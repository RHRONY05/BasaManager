# Data map

Where every piece of BasaManager's data lives, who can read and write it, and how long it stays. The database
part is complete as of task V4. The other stores (Redis, files, cookies, browser storage) **grow with each
task**: the tables below list what exists today and which task fills in the rest.

The **ER diagram and a page per table** (columns, keys, indexes, constraints) are generated from the real
database by tbls: [Database schema](../database/README.md). Never edit those pages by hand; run `pnpm db:docs`
after a migration. The rules behind them are in `.agent/03-DATABASE.md`. How the isolation works is in
[Multi-tenancy & row-level security](/concepts/multi-tenancy-and-rls).

## How to read the Postgres tables

- **Org** in "Read" means row-level security by `org_id`: a query only sees rows of the organisation in the
  transaction's `app.org_id` (set by `db.$tx`). The service then narrows further by role (for example a
  tenant sees only their own lease). The worker (`bm_worker`) bypasses RLS but always filters by org itself.
- **Write** names the code that changes the rows. All writes go through `db.$tx`, and most through the
  service named; "(task)" is when that service is built.
- Money is always integer **poisha** (`৳1 = 100`), stored as `bigint`.
- **History** tables have no `delete` grant for the API or the worker (`bm_app`, `bm_worker`): nothing, not
  even a bug, can remove their rows.

## Postgres tables

### Identity and access

| Table                 | What it holds                                         | Read                                                                                                                                          | Write                                   | Retention                                                     |
| --------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| `users`               | A person: email, password hash, name, phone           | Not org data (no RLS); auth/users services only                                                                                               | auth and users services (V5)            | Until account deletion, then anonymised (V15)                 |
| `oauth_accounts`      | Google sign-in link of a user                         | no RLS; auth service only                                                                                                                     | auth service (V5)                       | Deleted with the account                                      |
| `sessions`            | Refresh-token families (hashed token, device)         | no RLS; auth service only                                                                                                                     | auth service (V5)                       | Deleted 60 days after expiry (retention job)                  |
| `auth_tokens`         | Email-verify and password-reset tokens (hash)         | no RLS; auth service only                                                                                                                     | auth service (V5)                       | Single use; expired rows cleaned by retention                 |
| `organizations`       | A landlord's business                                 | Own org; with no org chosen, orgs the user is a member of; admin via the `admin_org_overview` view. Updated only by its landlord or the admin | organisations service (V6)              | Forever (suspended, never deleted)                            |
| `memberships`         | A user's role in an org (landlord, caretaker, tenant) | Org; with no org chosen, each user can read their own memberships in every org                                                                | organisations/invites services (V5, V6) | Marked `removed` (lease end, account deletion), never deleted |
| `caretaker_buildings` | Which buildings a caretaker may act on                | Org                                                                                                                                           | staff service (V6)                      | Deleted when the caretaker is removed                         |
| `invitations`         | Caretaker/tenant invites (hashed token)               | Org; one row by token hash via `app_find_invitation` (no org context)                                                                         | invites service (V5, V6, V7)            | Single use; expired rows cleaned by retention                 |

### Property and leases

| Table             | What it holds                                     | Read | Write                                       | Retention                                                  |
| ----------------- | ------------------------------------------------- | ---- | ------------------------------------------- | ---------------------------------------------------------- |
| `buildings`       | A building, its billing calendar, late-fee rule   | Org  | buildings service (V6)                      | Archived, never deleted while a lease exists               |
| `units`           | A flat, room or shop                              | Org  | buildings service (V6)                      | Archived, never deleted while a lease exists               |
| `unit_charges`    | Fixed monthly charges of a unit                   | Org  | buildings service (V6)                      | With the unit                                              |
| `leases`          | One tenancy of one unit (one live lease per unit) | Org  | leases service (V7), move-out service (V15) | Forever (history); its documents go 365 days after the end |
| `lease_tenants`   | Tenants on a lease                                | Org  | leases service (V7)                         | Forever                                                    |
| `lease_charges`   | Charges copied from the unit at lease start       | Org  | leases service (V7)                         | Forever                                                    |
| `deposit_entries` | Deposit ledger (received, refunded, applied)      | Org  | leases service (V7), move-out service (V15) | Forever                                                    |

### Billing and payments

| Table                 | What it holds                                     | Read | Write                          | Retention                                   |
| --------------------- | ------------------------------------------------- | ---- | ------------------------------ | ------------------------------------------- |
| `meter_readings`      | Monthly submeter readings                         | Org  | billing service (V8)           | Forever                                     |
| `bills`               | One bill per lease and month                      | Org  | billing service, worker (V8)   | Forever                                     |
| `bill_lines`          | Rent, charges, electricity, adjustments, late fee | Org  | billing service (V8)           | Forever; **history** (no delete)            |
| `payments`            | A payment, any method                             | Org  | payments service (V9, V10)     | Forever; voided, never deleted; **history** |
| `payment_allocations` | Which bill a payment paid, how much               | Org  | payments service (V9)          | Forever; **history**                        |
| `credit_entries`      | Lease credit ledger (overpayments)                | Org  | payments service (V9)          | Forever; **history**                        |
| `payment_intents`     | An SSLCommerz attempt (status, gateway response)  | Org  | payments service, worker (V10) | Forever                                     |
| `receipt_counters`    | Last receipt number per org and year              | Org  | payments service (V9)          | Forever                                     |
| `receipts`            | Receipt number and PDF reference                  | Org  | payments service (V9)          | Forever; **history**                        |

### Operations, files and messages

| Table                      | What it holds                                     | Read                                                                                                   | Write                                                                                                          | Retention                                                                                                                             |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `maintenance_requests`     | A repair request                                  | Org (service narrows to own lease / assigned buildings)                                                | maintenance service, `autoCloseRequests` (V12)                                                                 | Forever                                                                                                                               |
| `maintenance_events`       | Append-only timeline of a request                 | Org (service narrows to own lease / assigned buildings)                                                | maintenance service, `autoCloseRequests` (V12)                                                                 | Forever; **history** (no `DELETE` grant)                                                                                              |
| `notices`                  | Building notices                                  | Org (service scopes C to assigned buildings, T to active/notice leases)                                | notices service (V13)                                                                                          | Soft delete (`deleted_at`), hidden everywhere                                                                                         |
| `files`                    | One uploaded object (Cloudinary or local)         | Org; `kind = 'document'` never a caretaker (`no_caretaker_documents`)                                  | files service (V9, V12, V13), documents/retention (V13), reports and `renderStatements` (V14, `statement_pdf`) | Deleted with document, or tombstoned (`deleted_at`) until `retention` deletes the object; unattached uploads deleted after 24 h (V15) |
| `documents`                | Tenant documents (ID, agreement, other)           | Org, **and never a caretaker** (`no_caretaker`); tenants only their own lease, enforced by the service | documents service, retention job (V13)                                                                         | 365 days after the lease ends, or at once when the uploader (or a sole tenant, for NID files) deletes their account (V15)             |
| `notifications`            | In-app notifications                              | Only the user they belong to (`own_rows`)                                                              | notification pipeline (V11)                                                                                    | Kept; unreadable once the user is anonymised (V15)                                                                                    |
| `notification_preferences` | Per-type, per-channel opt in/out                  | no RLS; the user's own services and `bm_worker`                                                        | notifications service (V11)                                                                                    | Deleted with the account (`ON DELETE CASCADE`)                                                                                        |
| `push_subscriptions`       | Web Push endpoints of a user's devices            | no RLS; the user's own services and `bm_worker`                                                        | notifications service, worker (V11)                                                                            | Deleted with the account; dead endpoints deleted on 404/410                                                                           |
| `outbox`                   | Queue of emails/push/in-app and `pdf.render` jobs | **Only the worker** (`bm_app` has `INSERT` only, nothing else)                                         | API/worker insert (`createMany`), worker updates                                                               | `done` rows deleted after 30 days (V15); `pending`, `processing`, `failed` kept                                                       |
| `job_runs`                 | One row per scheduled job run                     | no RLS; worker and the `admin_health` view                                                             | worker (V11, V13)                                                                                              | Retention job                                                                                                                         |

### Views

| View                  | What it shows                                                                                         | Who                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `admin_org_overview`  | Per organisation: counts of buildings, units, leases, members                                         | Only when `app.is_admin = 'true'` (admin routes) |
| `admin_health`        | Job runs, failed outbox messages, flagged or stuck payment intents                                    | Same. No amounts, payloads or emails             |
| `admin_outbox_counts` | One row: `pending` and `failed` outbox counts (V14, lets `bm_app` count without `SELECT` on `outbox`) | Same. Counts only                                |

## Other stores

"Grows with each task": the rows below are what exists in the code today, plus the task that fills the rest.

| Store                                                  | Known so far                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Filled in by                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Redis keys                                             | `lock:job:deliverOutbox` (30s TTL), `lock:job:issueReminders` (120s TTL), `lock:job:retention` (120s TTL), `lock:job:autoCloseRequests`, `lock:job:monthlyStatements` & `lock:job:renderStatements` (120s TTL each) via `withJobLock` (`apps/worker/src/lib/jobLock.ts`); `reminder:sent:<billId>:<kind>` (30d TTL, `SET ... NX`) in `apps/worker/src/jobs/issueReminders.ts`; Socket.io Redis adapter/emitter pub/sub channels & rooms (`user:<id>`, `org:<id>`, `building:<id>`, `request:<id>`)                                                               | V5 (rate limits), V11 (jobs, sockets), V12 (auto-close & `request:<id>` rooms), V13 (`retention`, `building:<id>`) |
| Cloudinary folders (`basamanager/<env>/org/<orgId>/…`) | `basamanager/<appEnv>/org/<orgId>/<kind>/<fileId>` (`type: 'authenticated'` + `_thumb` for images; kinds include `payment_proof`, `maintenance_photo`, `document`, `statement_pdf` (`resource_type: raw`, created empty by `reports.service.ts` / `monthlyStatements.ts`, filled by `renderStatements.ts`), `settlement_pdf` (V15, created empty by `moveout.service.ts`, filled by `renderStatements.ts`)) in `apps/api/src/modules/files/files.service.ts` and `apps/api/src/config/storage/index.ts`. Dev and test use `LocalStorageDriver` (`.data/uploads`) | V9, V12, V13 (files & documents), V14 (statement PDFs)                                                             |
| Cookies (access, refresh, CSRF)                        | `bm_at` (also read by Socket.io handshake in `apps/api/src/realtime/io.ts`), `bm_rt`, `bm_csrf`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | V5 (auth), V11 (Socket.io handshake)                                                                               |
| Browser `localStorage`                                 | `bm.lng`: chosen interface language (`apps/web/src/lib/lng.ts`); `bm:push-optin-dismissed`: `'1'` once a tenant dismisses the Web Push opt-in card (`apps/web/src/pages/tenant/HomePage.tsx`)                                                                                                                                                                                                                                                                                                                                                                    | Web tasks from V5 on, V11 (push card)                                                                              |
| Browser cache (TanStack Query)                         | In-memory query cache (`keys.notifications()`, `keys.unreadNotificationCount()`, `keys.notificationPreferences()`, `keys.publicConfig()`, `keys.maintenanceRequests()`, `keys.maintenanceRequest(id)`, `keys.notices()`, `keys.leaseDocuments(leaseId)`) invalidated live by `apps/web/src/app/RealtimeProvider.tsx` (`notification:new`, `bill:updated`, `payment:updated`, `notice:posted`, `maintenance:updated`) and mutation hooks                                                                                                                          | Web tasks from V5 on, V11 (realtime), V12 (maintenance), V13 (notices, documents)                                  |

## What happens to each kind of data over time

The rules for deleting, anonymising and keeping data (lease end, account deletion, the retention job and its 365 day, 24 hour, 30 day and 60 day limits) are in [Data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md). The move-out data (settlement JSON, deposit entries, final bill, settlement PDF) is described in [Move-out & settlement](../features/move-out.md).
