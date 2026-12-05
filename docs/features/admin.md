# Admin

> Platform administration: the platform owner can see how big each organisation is, check that the background jobs are healthy, and suspend or reactivate an organisation, without ever being able to read rent amounts, payments, bills or tenant documents. Written in task V14 (stories X1 to X3) from the code and tests on this branch. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

- **Organisation list** (`/a`, `GET /api/admin/orgs?q=&cursor=&limit=`): every organisation with `name`, `slug`, `status` (`active` or `suspended`), `isDemo`, `createdAt` and four counts: `buildingCount`, `unitCount` (both non-archived), `activeLeaseCount` (leases in `active` or `notice`) and `memberCount` (active memberships). Newest first, keyset pagination (default 25 per page, the web asks for 50), search by name or slug.
- **System health** (`/a/health`, `GET /api/admin/health`): the 50 newest cron job runs, failed outbox messages, flagged payment intents, payment intents stuck in `initiated` for 30+ minutes, and four counts (`orgs`, `suspendedOrgs`, `outboxPending`, `outboxFailed`). No amounts, no message bodies, no emails.
- **Suspend** (`POST /api/admin/orgs/:id/suspend` with a required `reason` of 3 to 500 characters): sets `organizations.status = 'suspended'` and, in the same transaction, queues one `org.suspended` outbox row addressed to the organisation's landlord. The transaction runs in the org-less admin context (`orgId: null`), so the outbox row has `org_id` NULL and names the organisation in `payload.orgId`. After the commit, open sockets of the members leave the organisation's realtime rooms; they cannot rejoin while it is suspended. Nothing is deleted.
- **Reactivate** (`POST /api/admin/orgs/:id/reactivate`, optional `reason`): sets the status back to `active`. It sends **no** email and the `reason` is accepted but not stored.
- **What a suspension does to the members:** every organisation route answers `423 ORG_SUSPENDED`; the PWA shows a full-page "This account is suspended" screen with an organisation switcher and sign-out; most cron jobs skip the organisation (see section 10 for the exact list).
- **`isPlatformAdmin`:** `GET /api/me` returns `user.isPlatformAdmin`, and the web app derives the `admin` role from it so the router sends the admin to `/a`. An admin normally has no memberships and never sends `X-Org-Id`. A platform admin who also holds a membership stays on `/a` until they pick an organisation in the org switcher. For a platform admin the switcher always shows its menu, even with exactly one membership: the admin's organisation(s) plus an "Admin console" entry (`useAuth().switchToAdmin()`, goes back to `/a` without a reload). After picking an organisation they work in it.

What an admin can **not** do: read or edit buildings, leases, bills, payments, receipts, documents or notices of an organisation, impersonate a member, or delete an organisation. Stories from `.agent/01-PRODUCT.md`: **X1** list organisations with usage numbers, **X2** suspend or reactivate, **X3** system health.

## 2. Explain it in 2 minutes

> "The admin is a person who runs the platform, not a landlord. Our database is locked so that every row of every organisation is only visible when the connection says 'I am working for organisation X'. The admin's connection says 'I am the admin, and I work for no organisation', so Postgres shows them zero rows of bills, payments, leases or documents. That is not a rule in my JavaScript, it is the database refusing.
>
> The admin screens still need numbers, so I gave the database three read-only views that were written by the database owner and that return only counts and statuses: one row per organisation with its counts, one list of job runs and problems, and one row with the outbox totals. Each view checks 'is this connection an admin?' itself and returns nothing otherwise, and it is marked `security_barrier` so nobody can sneak a clever filter in ahead of that check.
>
> Suspending an organisation is one transaction: lock the organisation row, flip the status, and write a notification row for the landlord. From the next request on, the API middleware answers 423 for that organisation, the web app shows the suspended screen, and the worker skips the organisation's scheduled work. The one thing the worker still delivers for a suspended organisation is the suspension notice itself. Reactivating flips the status back and says nothing."

## 3. Level 0 diagram

![Admin and suspension, level 0](../diagrams/admin/l0-admin.svg)

Actors: the platform admin (no organisation) and the members of an organisation (landlord, caretaker, tenant). Data in: list, health and suspend or reactivate requests. Data out: metadata-only JSON, the `423` lock-out with the suspended screen, and the `org.suspended` email. Stores: the three admin views, the `organizations` and `outbox` tables, and the RLS-protected tables that the admin context cannot read.

## 4. Level 1 diagram

![Admin and suspension, level 1](../diagrams/admin/l1-admin.svg)

1. **Admin route chain** ([admin.routes.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/admin/admin.routes.ts)): `generalLimiter`, `requireUser` (`401` when not signed in), then `requirePlatformAdmin` (`403 FORBIDDEN` unless `req.user.isPlatformAdmin`). `requireMembership` is **not** on this router, so `X-Org-Id` is ignored.
2. **`AdminService`:** every method calls `db.$tx({ orgId: null, userId, role: null, isAdmin: true }, ...)`, also suspend and reactivate, so the admin never gets org-scoped visibility of the target organisation. `db.$tx` sets `app.org_id` (always empty here), `app.user_id`, `app.role` and `app.is_admin = 'true'` for that transaction only (`set_config(..., true)`).
3. **Enforcement, three places:** the API (`createRequireMembership` throws `423` when `membership.org.status === 'suspended'`), the web app (`RequireRole` renders `SuspendedPage`), and the worker (cron jobs filter on `org.status`, `deliverOutbox` skips org events).

## 5. Level 2 diagram

![Admin RLS and security-barrier views, level 2](../diagrams/admin/l2-admin-rls-views.svg)

The guarantee is: **an admin transaction can read platform metadata but cannot read customer rows.** Why it holds:

1. **The API role cannot skip RLS.** `bm_app` is `NOBYPASSRLS`, and the org tables have `FORCE ROW LEVEL SECURITY`.
2. **The org policy compares with an empty setting.** On the 20 tables the test checks, the `org_isolation` policy is `org_id = nullif(current_setting('app.org_id', true), '')::uuid`. The admin context sets `app.org_id` to `''`, so `nullif` gives `NULL`, `org_id = NULL` is never true, and the table returns **zero rows**. `app.is_admin` is not part of `org_isolation`, so setting it does not widen access to those tables. (`organizations` itself has the `org_self` policy, which does let an admin context read all organisation rows, and that is what suspend and reactivate use.)
3. **The views run with the owner's rights.** `admin_org_overview`, `admin_health` (migration `20261108000300_constraints_grants_views`) and `admin_outbox_counts` (migration `20261206000000_admin_outbox_counts`) are owned by `bm_owner`, the database superuser in our containers, so inside the view the underlying tables are readable. A view runs with its owner's privileges unless it is declared `security_invoker`, which these are not.
4. **The view is its own gatekeeper.** Each ends in `WHERE current_setting('app.is_admin', true) = 'true'`; without the flag the view returns no rows (the test "views do return rows for the admin context, and none without it"). `WITH (security_barrier = true)` stops the planner from evaluating a caller's own `WHERE` functions before that check, which would otherwise let a clever filter leak hidden rows through error messages or side effects.
5. **Why a third view.** `bm_app` has no `SELECT` on `outbox` (only `INSERT`, see `role-grants.int.test.ts`), so `getHealth` could not count it directly. `admin_outbox_counts` returns just `pending` and `failed` counts, and `bm_app` gets `SELECT` on the view only.
6. **No sensitive columns.** The views expose names, statuses, counts and timestamps. The test "the views expose no money, payload, error or email columns" checks the column names.

## 6. Sequence diagrams

### 6.1 Main flow: suspend, email, tenant sees the suspended page

```mermaid
sequenceDiagram
  autonumber
  actor A as Platform admin (/a)
  participant API as API (requirePlatformAdmin -> AdminService)
  participant DB as PostgreSQL
  participant W as Worker (deliverOutbox, every 15 s)
  participant M as Landlord / tenant PWA

  A->>API: POST /api/admin/orgs/:id/suspend { reason }
  API->>API: generalLimiter, requireUser, requirePlatformAdmin, validate(params, body)
  API->>DB: BEGIN $tx (is_admin true, org_id empty)
  API->>DB: SELECT ... FROM organizations WHERE id FOR UPDATE
  API->>DB: UPDATE organizations SET status = 'suspended'
  API->>DB: INSERT outbox (org_id NULL, type org.suspended, payload { orgId, reason, orgName, recipientUserIds: [created_by] })
  API->>DB: COMMIT
  API-->>A: 200 { data: { id, status: 'suspended' } }

  W->>DB: claim pending outbox rows
  Note over W: org is suspended, but row.type = 'org.suspended' is exempt from the skip
  W->>DB: INSERT notification (in-app) for the landlord
  W-->>M: email "Account notice: <org> suspended" (SMTP / Mailpit)

  M->>API: GET /api/dashboard/landlord (X-Org-Id)
  API->>DB: membership + org.status
  API-->>M: 423 { error: { code: 'ORG_SUSPENDED' } }
  M->>API: GET /api/me
  API-->>M: memberships[].orgStatus = 'suspended'
  M->>M: RequireRole renders SuspendedPage (switch org or sign out)
```

### 6.2 Failure paths and reactivation

```mermaid
sequenceDiagram
  autonumber
  actor X as Caller
  participant API as API (/api/admin/*)
  participant DB as PostgreSQL

  alt Not signed in
    X->>API: any /api/admin route
    API-->>X: 401 UNAUTHENTICATED
  else Signed in but not a platform admin (landlord, caretaker, tenant)
    X->>API: any /api/admin route
    API-->>X: 403 FORBIDDEN
  else Admin suspends an already suspended org
    X->>API: POST /suspend
    API->>DB: SELECT ... FOR UPDATE (status suspended)
    API-->>X: 409 INVALID_TRANSITION (no second outbox row)
  else Unknown org id
    X->>API: POST /suspend
    API-->>X: 404 NOT_FOUND
  else Reactivate
    X->>API: POST /reactivate
    API->>DB: FOR UPDATE, status suspended -> active (no outbox row)
    API-->>X: 200 { id, status: 'active' }
  end
```

## 7. Code walk

### Shared

- [packages/shared/src/api/admin.ts](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/admin.ts): `adminOrgsQuerySchema` (`q` up to 200 chars, cursor, limit), `adminOrgDtoSchema`, `suspendOrgRequestSchema` (trimmed `reason`, 3 to 500), `reactivateOrgRequestSchema` (optional `reason`, defaults to `{}`), `adminOrgStatusDtoSchema` (`{ id, status }`), `adminHealthDtoSchema` with `healthItemDtoSchema` and the `counts` object.
- [packages/shared/src/api/auth.ts](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/auth.ts): `isPlatformAdmin` on the `/me` user and `orgStatus` on each membership summary.
- [packages/shared/src/notifications.ts](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/notifications.ts): `org.suspended` is a locked type (`in_app: true, email: true, push: false`), so a user cannot opt out of it.
- [packages/shared/src/errors.ts](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/errors.ts): `ORG_SUSPENDED` is HTTP 423, `INVALID_TRANSITION` is 409.

### API

- [apps/api/src/app.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts): mounts `/api/admin`.
- [apps/api/src/modules/admin/admin.routes.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/admin/admin.routes.ts): the guard chain and the four routes; `requirePlatformAdmin` is defined here.
- [apps/api/src/modules/admin/admin.controller.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/admin/admin.controller.ts): thin wrappers that read the validated input and call the service.
- [apps/api/src/modules/admin/admin.service.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/admin/admin.service.ts):
  - `listOrgs`: raw SQL on `admin_org_overview`; `ILIKE` search on name or slug with `%`, `_` and `!` escaped; keyset cursor `(created_at, id) < (...)` encoded as base64url JSON; fetches `limit + 1` rows to know whether there is a next page; a bad cursor is `400`.
  - `getHealth`: four queries on the views (`counts`, `admin_outbox_counts`, the 50 newest `job_run` rows, and every `outbox_failed` / `intent_flagged` / `intent_stuck` row), then groups the alert rows by `kind`.
  - `suspendOrg` and `reactivateOrg`: `SELECT ... FOR UPDATE` on the organisation, `404` if missing, `409 INVALID_TRANSITION` if already in the target state, update, and (suspend only) `outboxMessage.createMany`.
- [apps/api/src/middleware/org.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/middleware/org.ts): `createRequireMembership` loads the membership with `org.status` and throws `423 ORG_SUSPENDED`. User-level routes (`/api/me`, `/api/notifications`, `/api/auth/*`) do not use it, so members can still sign in, read `/me` and sign out.
- [apps/api/src/modules/users/users.service.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/users/users.service.ts): `getMe` returns `isPlatformAdmin` and `orgStatus`.
- [apps/api/src/config/db.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/config/db.ts): `$tx` runs the `set_config` call that carries `app.org_id`, `app.user_id`, `app.role` and `app.is_admin`.

### Database

- [apps/api/prisma/migrations/20261108000200_rls/migration.sql](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000200_rls/migration.sql): `org_isolation` on the org tables, `org_self` on `organizations`, the INSERT-only `app_insert` policy on `outbox`.
- [apps/api/prisma/migrations/20261108000300_constraints_grants_views/migration.sql](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000300_constraints_grants_views/migration.sql): revokes `SELECT` on `outbox` from `bm_app`; creates `admin_org_overview` and `admin_health` as `security_barrier` views gated on `app.is_admin`.
- [apps/api/prisma/migrations/20261206000000_admin_outbox_counts/migration.sql](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261206000000_admin_outbox_counts/migration.sql): `admin_outbox_counts` (`pending`, `failed`).

### Worker

- [apps/worker/src/jobs/deliverOutbox.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): for any row whose organisation is suspended, marks it done without delivering, except `type === 'org.suspended'`; `resolveDeliveryPlan` builds the `org.suspended` title, body and recipients.
- [apps/worker/src/emails/render.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/emails/render.ts): the suspension email (subject `Account notice: <org> suspended`).
- Cron jobs that filter on `org.status`: [generateBills.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/generateBills.ts), [applyLateFees.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/applyLateFees.ts), [issueReminders.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/issueReminders.ts), [autoCloseRequests.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.ts), [monthlyStatements.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/monthlyStatements.ts), [renderStatements.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/renderStatements.ts) and [retention.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/retention.ts).

### Web

- [apps/web/src/lib/api/admin.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/admin.ts): `useAdminOrgs` (infinite query, own fetch that adds `X-Org-Id` only if one is set), `useAdminHealth`, `useSuspendOrg`, `useReactivateOrg` (both invalidate `['admin', 'orgs']` and the health key).
- [apps/web/src/app/auth/AuthContext.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/auth/AuthContext.tsx): `role = user.isPlatformAdmin ? 'admin' : activeOrg.role`.
- [apps/web/src/app/auth/guards.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/auth/guards.tsx): `RequireRole` lets platform admins into `admin` routes and renders `SuspendedPage` when `activeOrg.orgStatus === 'suspended'`.
- [apps/web/src/pages/shared/SuspendedPage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/shared/SuspendedPage.tsx): the "This account is suspended" screen, the organisation switcher (only if the user has more than one membership) and Sign out.
- [apps/web/src/pages/admin/AdminPage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/admin/AdminPage.tsx): search with a debounce, All / Active / Suspended filter (filters the loaded pages in the browser, the API has no status filter), the reason dialog (Escape closes it; a suspension reason under 3 characters is refused client-side first), "Load more".
- [apps/web/src/pages/admin/AdminHealthPage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/admin/AdminHealthPage.tsx), [apps/web/src/app/layouts/AdminLayout.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/layouts/AdminLayout.tsx), [apps/web/src/app/RealtimeProvider.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx): the health screen (counts plus four tables), the admin shell with two tabs, and the provider that does not load buildings for an admin or a suspended organisation.

## 8. Where the data lives

| Data                                               | Store                                                                                                                      | Who can read / write                                                                   | Protection                                                                             |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Organisation status                                | `organizations.status` (`active` / `suspended`)                                                                            | Members read their own org; admin context reads all and updates through `AdminService` | RLS policy `org_self`; only `/api/admin` sets `isAdmin: true`                          |
| Per-org usage counts                               | View `admin_org_overview`                                                                                                  | Admin context only                                                                     | `bm_owner` view, `security_barrier`, `app.is_admin` gate, no money or personal columns |
| Job runs, failed outbox, flagged and stuck intents | View `admin_health` (from `job_runs`, `outbox`, `payment_intents`)                                                         | Admin context only                                                                     | Same; columns are `kind, id, org_id, name, status, attempts, at, finished_at`          |
| Outbox totals                                      | View `admin_outbox_counts` (`pending`, `failed`)                                                                           | Admin context only                                                                     | Same; `bm_app` has no `SELECT` on `outbox` itself                                      |
| Suspension notice                                  | `outbox` row `org.suspended` with `payload { reason, orgName, recipientUserIds }`, then a `notifications` row and an email | API inserts, worker reads and delivers; the landlord reads the notification            | `bm_app` is `INSERT`-only on `outbox`; the type is locked on in preferences            |
| Platform-admin flag                                | `users.is_platform_admin`                                                                                                  | Returned on `/me`; no API endpoint sets it (the demo seed creates `admin@demo.test`)   | Checked server-side on every `/api/admin` request                                      |
| Browser cache                                      | Query keys `adminOrgs(filters)`, `adminHealth()`, `me()`                                                                   | The signed-in user                                                                     | Invalidated after suspend and reactivate                                               |

## 9. Data lifecycle

- **Create:** a new organisation starts `active` and appears in `admin_org_overview` immediately. The views are plain (non-materialised) views, so counts are always current.
- **Suspend:** one transaction flips the status and inserts the `org.suspended` outbox row. **Nothing is deleted or anonymised**: buildings, leases, bills, files and memberships stay exactly as they are (checked by the first test in `suspend.int.test.ts`). Members can still sign in; their user-level data (`/me`, notifications) keeps working.
- **Reactivate:** status back to `active`, no outbox row. Members regain access on their next request; the web app learns it the next time it reads `/me` (sign in again or refresh).
- **Missed work:** while suspended, bills are not generated, late fees and reminders are not sent, and monthly statements are not queued. Reactivation does not replay them; each job simply works again on its next run (the test "after reactivation the org is processed again").
- **Organisations are never deleted** (the data map lists organisations as "Forever (suspended, never deleted)"). The outbox row for the notice is a normal outbox row, with the same cleanup as any other (see the data map and `retention.ts`).

## 10. Edge cases & failure modes

| Case                                   | What happens                                                                                                                                                            | Where                                                 | Proven by                                                                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not signed in / not an admin           | `401` / `403 FORBIDDEN` on every admin route                                                                                                                            | `requireUser`, `requirePlatformAdmin`                 | `orgs.int.test.ts` "non-admins get 403 ..., anonymous gets 401"; `health.int.test.ts` "non-admin 403, anonymous 401"; `suspend.int.test.ts` "only a platform admin" |
| Admin reads financial tables           | Zero rows on all 20 listed tables                                                                                                                                       | RLS `org_isolation` with empty `app.org_id`           | `admin-rls.int.test.ts` "as admin with no org, %s returns zero rows"                                                                                                |
| Views without the admin flag           | Zero rows                                                                                                                                                               | view `WHERE current_setting('app.is_admin') = 'true'` | `admin-rls.int.test.ts` "the admin views do return rows ..., and none without it"                                                                                   |
| Views leaking columns                  | Column names contain no `poisha`, `amount`, `payload`, `error`, `email`, `phone`, `reference`                                                                           | view definitions                                      | `admin-rls.int.test.ts` "the views expose no money, payload, error or email columns"                                                                                |
| Health payload hygiene                 | The response contains no outbox payload, error text or amount                                                                                                           | `getHealth` maps only safe columns                    | `health.int.test.ts` "reports job runs (50 newest) ..."                                                                                                             |
| Two admins suspend at once             | The second waits on `FOR UPDATE`, then sees `suspended` and gets `409`; only one outbox row exists                                                                      | `suspendOrg`                                          | `suspend.int.test.ts` "suspending twice ... 409" (sequential proof of the state check; the row lock gives the concurrent case the same result)                      |
| Reactivate an active org               | `409 INVALID_TRANSITION`                                                                                                                                                | `reactivateOrg`                                       | `suspend.int.test.ts` "state errors"                                                                                                                                |
| Bad input                              | Missing, empty, short (<3) or long (>500) `reason`: `400`; unknown org `404`; non-UUID id `400`                                                                         | Zod `validate`, service                               | `suspend.int.test.ts` "validation: ..."                                                                                                                             |
| Suspended member signs in              | Sign-in and `/me` work; org routes `423`; user-scoped routes (notifications) still `200`                                                                                | `createRequireMembership` only on org routers         | `suspend.int.test.ts` "members can still sign in and read /me, but every org route answers 423"                                                                     |
| Other organisations                    | Unaffected                                                                                                                                                              | status is per organisation                            | `suspend.int.test.ts` "other organisations are unaffected"                                                                                                          |
| Reactivate                             | Access restored, zero new outbox rows                                                                                                                                   | `reactivateOrg`                                       | `suspend.int.test.ts` "reactivate restores access and sends no email"                                                                                               |
| Recipient of the notice                | `organizations.created_by` (the admin context cannot read memberships); the worker checks that user's active membership in `payload.orgId`                              | `suspendOrg`, `deliverOutbox`                         | `suspend.int.test.ts` "suspends: ..."; `deliverOutbox.test.ts` "org-less org.suspended row"                                                                         |
| Admin transaction context              | Every admin service transaction has `orgId: null`                                                                                                                       | `AdminService`                                        | `admin.service.test.ts` "every transaction the admin service opens is an org-less admin context"                                                                    |
| `admin_outbox_counts` view             | No rows without the admin flag; only `pending` and `failed` columns                                                                                                     | view `WHERE app.is_admin`                             | `admin-rls.int.test.ts` "admin_outbox_counts: ..."                                                                                                                  |
| Suspended member's sockets             | Leave the org, landlord, building and request rooms on suspension; reconnecting or `room:join` is refused until reactivation                                            | `leaveOrgRooms`, `io.ts` `status = 'active'` filters  | `realtime.int.test.ts` "V14 review S3"                                                                                                                              |
| Pending mail of a suspended org        | Skipped (marked done, not sent) except `org.suspended`                                                                                                                  | `deliverOutbox`                                       | `deliverOutbox.test.ts` "skips suspended org events except org.suspended"                                                                                           |
| Cron for a suspended org               | `generateBills` processes only active orgs; same filter in `applyLateFees`, `issueReminders`, `autoCloseRequests`, `monthlyStatements`, `renderStatements`, `retention` | `org.status` filters                                  | `suspended-jobs.int.test.ts` (generateBills, then reactivation); `monthly-statements.int.test.ts`; `autoCloseRequests.test.ts`; `renderStatements.test.ts`          |
| Jobs that do **not** check the status  | `activateDueLeases`, `recheckPaymentIntents` and `renderReceipts` have no `org.status` filter, so they still run for a suspended organisation                           | those job files                                       | (not covered; see the disagreements list in the hand-off)                                                                                                           |
| Admin with a stale org header          | Ignored: `/api/admin` never reads `X-Org-Id`                                                                                                                            | router has no `requireMembership`                     | `suspend.int.test.ts` admin calls send no org header                                                                                                                |
| Admin with exactly one membership      | The org switcher still shows its menu (the org plus "Admin console"), so the admin can reach their organisation and come back                                           | `OrgSwitcher.tsx`, `AuthContext.switchToAdmin`        | `OrgSwitcher.test.tsx` "with ONE membership"                                                                                                                        |
| Socket eviction fails after the commit | The suspension stays committed; the controller logs a warning and still answers `200` (rejoin is refused by the status filters anyway)                                  | `AdminController.suspendOrg`                          | `admin.controller.test.ts` "still answers 200 when the post-commit socket eviction throws"                                                                          |
| `room:join` races a suspension         | The room is re-checked after the join and left again if the org is no longer active                                                                                     | `io.ts` `room:join`                                   | `io.test.ts` "leaves the room again when the org was suspended during the join"                                                                                     |
| Known limitation: reactivation         | Open sockets are not put back into the staff rooms; members get `org:*` / `building-staff:*` events again after a reconnect or reload                                   | `reactivateOrg`                                       | none (accepted)                                                                                                                                                     |
| Known limitation: notice recipient     | `org.suspended` goes to `organizations.created_by`; if that user has left the organisation, nobody is emailed                                                           | `deliverOutbox`                                       | none (accepted)                                                                                                                                                     |
| Admin UI                               | Escape closes the dialog; reason under 3 characters is refused; filters, search                                                                                         | `AdminPage.tsx`                                       | `AdminPage.test.tsx`, `admin.spec.ts`                                                                                                                               |

## 11. Security

- **Admin power is bounded by the database, not by code:** even a bug in `AdminService` cannot return a bill, because the role and the RLS policies return no rows for those tables. The proof is a SQL-level test, not a controller test.
- **The only way past RLS is three tiny views**, read-only (`INSERT`/`UPDATE`/`DELETE` revoked), with fixed columns, a gate on `app.is_admin`, and `security_barrier`.
- **Authorisation is server-side:** `isPlatformAdmin` is read from the user row by `requireUser` on each request; the client's `admin` role only decides which screens to show. Nothing in the request body or headers can grant it.
- **No privilege-escalation endpoint:** no route sets `is_platform_admin`; it is created by seed or by hand in the database.
- **Mandatory notice:** `org.suspended` is a locked notification type, so the landlord cannot switch the email off, and the worker's suspended-org skip has an explicit exemption for it.
- **Reason text** is stored in the outbox payload and sent in the landlord's email; the API trims and bounds it (3 to 500 characters), and the email template renders it as text.
- **Rate limiting:** `generalLimiter` runs before authentication on the admin router.

## 12. Concepts used

- [Multi-tenancy & row-level security](/concepts/multi-tenancy-and-rls) (**new to the owner**: `NOBYPASSRLS`, `FORCE`, policies, and `security_barrier` views that run as their owner).
- [Authorization](/concepts/authorization): organisation roles (`requireRole`) versus the platform flag (`requirePlatformAdmin`).
- [Notification pipeline (outbox)](/concepts/notification-pipeline-outbox): why the suspension notice is allowed through.
- [Background jobs & cron](/concepts/background-jobs): `job_runs` feeds `admin_health`.
- [Transactions & locking](/concepts/transactions-and-locking): `SELECT ... FOR UPDATE` on the organisation row.

## 13. Tests

| Layer       | File                                                                                                                                                                                                                                                 | Proves                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Unit (API)  | [admin.service.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/admin/admin.service.test.ts)                                                                                                                          | Cursor handling, DTO mapping, transition errors                                                     |
| Integration | [admin-rls.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/admin/admin-rls.int.test.ts)                                                                                                                                 | Admin context reads zero rows of the 20 tables; views work only with the flag; no sensitive columns |
| Integration | [orgs.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/admin/orgs.int.test.ts)                                                                                                                                           | Counts computed by hand, search, pagination, role checks, no financial fields                       |
| Integration | [health.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/admin/health.int.test.ts)                                                                                                                                       | 50 newest job runs, failed outbox, flagged and stuck intents, counts, no leaked payload             |
| Integration | [suspend.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/admin/suspend.int.test.ts)                                                                                                                                     | Suspend, outbox row, 423, 409, 404, 400, reactivate without email                                   |
| Integration | [suspended-jobs.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/admin/suspended-jobs.int.test.ts)                                                                                                                       | `generateBills` skips a suspended org and resumes after reactivation                                |
| Integration | [role-grants.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/role-grants.int.test.ts), [schema-extras.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/schema-extras.int.test.ts)           | `bm_app` has no `SELECT` on `outbox`; view and grant details                                        |
| Worker unit | [deliverOutbox.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.test.ts)                                                                                                                                | Suspended-org skip with the `org.suspended` exemption                                               |
| Web         | [AdminPage.test.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/admin/AdminPage.test.tsx), [AdminHealthPage.test.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/admin/AdminHealthPage.test.tsx) | Filters, reason validation, reactivate, health tables without money                                 |
| E2E         | [admin.spec.ts](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/admin.spec.ts)                                                                                                                                                           | Admin signs in, sees no amounts, suspends and reactivates, views health, landlord regains access    |

Run: `pnpm db:up`, then `pnpm test:int -- admin` (integration), `pnpm test` (unit), `pnpm test:e2e -- admin` (browser).

## 14. Try it yourself

1. `pnpm db:up && pnpm dev`, sign in as `admin@demo.test` (password in the seed file). `GET /api/me` shows `isPlatformAdmin: true` and no memberships; the app lands on `/a`.
2. On `/a` find "Rahman Properties": 2 buildings, 10 units, 8 active leases. Inspect the `GET /api/admin/orgs` response: no money, no tenant names.
3. Suspend it with a reason, then sign in as `landlord@demo.test` in another browser: org screens show "This account is suspended", the API answers `423`, and Mailpit (`http://localhost:8025`) holds the suspension email. Reactivate and refresh.
4. **Break it:** in `admin-rls.int.test.ts` add `'organizations'` to the `FINANCIAL_AND_PERSONAL` list and run `pnpm test:int -- admin-rls`. The new case fails with a count above zero, because `organizations` has the `org_self` policy that deliberately lets the admin context read every organisation row. That is the difference between an organisation's own row (readable, needed to suspend it) and its money and people (not readable). Revert afterwards.

## 15. Self-check

1. **Why does `app.is_admin = 'true'` not let an admin transaction read `bills`?**
   <details><summary>Show answer</summary>

   The `org_isolation` policy on `bills` only compares `org_id` with `app.org_id`. It never looks at `app.is_admin`. The admin context sets `app.org_id` to an empty string, which becomes `NULL`, so no row matches and the query returns zero rows.
   </details>

2. **How can the three admin views return data when the caller cannot read the tables underneath?**
   <details><summary>Show answer</summary>

   They are owned by `bm_owner` (the database superuser in our containers) and are not `security_invoker`, so they run with the owner's privileges. They gate themselves with `WHERE current_setting('app.is_admin', true) = 'true'` and use `security_barrier` so the caller cannot push a filter ahead of that gate.
   </details>

3. **Why was `admin_outbox_counts` added instead of counting `outbox` in `AdminService`?**
   <details><summary>Show answer</summary>

   `bm_app` is `INSERT`-only on `outbox`; the migration revoked `SELECT`. The view returns just the `pending` and `failed` counts to the admin context.
   </details>

4. **What happens if two admins press Suspend on the same organisation at the same time?**
   <details><summary>Show answer</summary>

   `suspendOrg` locks the organisation row with `FOR UPDATE`. The second transaction waits, then sees status `suspended` and throws `409 INVALID_TRANSITION`, so only one `org.suspended` outbox row and one email exist.
   </details>

5. **What happens to emails and bills queued for an organisation at the moment it is suspended?**
   <details><summary>Show answer</summary>

   `deliverOutbox` marks queued rows of a suspended organisation done without sending them, except `org.suspended`. Bill generation, late fees, reminders, auto-close, monthly statements, statement rendering and retention skip the organisation. Nothing is replayed after reactivation.
   </details>

6. **Does reactivating send an email?**
   <details><summary>Show answer</summary>

   No. `reactivateOrg` writes no outbox row and the optional `reason` is not stored. (`04-API.md` says suspend "emails the landlord", which is only true for suspend.)
   </details>

7. **A suspended landlord opens the app. What can they still do?**
   <details><summary>Show answer</summary>

   Sign in, read `/api/me` and notifications, switch to another organisation they belong to, and sign out. Every organisation route answers `423 ORG_SUSPENDED`, and the web app shows `SuspendedPage`.
   </details>

8. **Which scheduled jobs still run for a suspended organisation, and why does it matter?**
   <details><summary>Show answer</summary>

   `activateDueLeases`, `recheckPaymentIntents` and `renderReceipts` have no organisation-status check. For example a lease due to start is still activated and the payment-intent re-check still runs, so "suspended" does not freeze everything.
   </details>
