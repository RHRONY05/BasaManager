# Dashboards & reports

> Three role-scoped dashboards (landlord, caretaker, tenant) that turn bills, units, readings, claims, notices and requests into a handful of numbers, plus PDF statements that are built in the background by the worker. Written in task V14 (stories R1 to R4) from the code and tests on this branch. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

Each role opens to a screen that answers "what needs me today?". Every number is computed on request from the live tables, inside one database transaction, for one organisation. Nothing is stored or cached on the server.

- **Landlord dashboard** (`/l`, `GET /api/dashboard/landlord?month=YYYY-MM`): billed, collected, outstanding, overdue, occupancy, open requests by priority, and a six-month billed-vs-collected history.
- **Caretaker dashboard** (`/c`, `GET /api/dashboard/caretaker`): readings still missing this month, payment claims waiting for confirmation, and the requests assigned to this caretaker, all limited to the buildings the caretaker is assigned to.
- **Tenant dashboard** (`/t`, `GET /api/dashboard/tenant`): total due, the earliest due date, an overdue flag, the latest notice for the tenant's building(s), and the tenant's open requests.
- **Statements** (`/l/reports`, `POST /api/reports/statements`): a landlord asks for a PDF of one building and one month, or of one lease and a date range. The API answers `202` straight away with a `fileId`; the worker renders the PDF; the page polls `GET /api/files/:id/url` until it stops saying "rendering" and then downloads through a 5-minute signed URL.
- **Monthly statements** (cron `monthlyStatements`, 1st of the month 06:00 Asia/Dhaka): one statement per active building for the previous month, plus a `statement.monthly` email to the landlord that links to `/l/reports?statement=<fileId>&org=<orgId>`: the Reports page polls that file and shows its download button. Suspended organisations are skipped.

Stories from `.agent/01-PRODUCT.md`: **R1** landlord dashboard, **R2** monthly and on-request PDF statements, **R3** caretaker "today" screen, **R4** tenant home screen.

## 2. Explain it in 2 minutes

> "When a landlord opens the app, the server runs six small queries in parallel inside one transaction that is locked to their organisation. It sums the bills of the chosen month for 'billed' and 'collected', sums everything still unpaid across all months for 'outstanding', counts unpaid bills whose due date is before today in Dhaka for 'overdue', counts units that have a live lease for 'occupancy', and groups open maintenance requests by priority. The chart is the same sum repeated for the six months ending at the chosen month, with zeros filled in for months without bills.
>
> Caretakers and tenants get the same idea with a narrower filter. A caretaker only sees buildings they are assigned to; a tenant only sees leases they are on. If a caretaker has no building, or a tenant has no live lease, they get an empty dashboard, not an error.
>
> Statements are different because a PDF is slow. The landlord clicks Generate; in one transaction the API stores an empty placeholder row in `files` and a `pdf.render` row in the outbox, and returns `202`. A worker job that runs every minute claims those rows, builds an HTML page, prints it to A4 with headless Chrome (Puppeteer), saves it privately and fills in the file size and hash. Until then the download endpoint says `202 rendering`; after that it returns a signed URL that expires in five minutes. On the 1st of each month a cron job does the same for every building and uses a unique key per building and month, so running it twice never creates a second statement."

## 3. Level 0 diagram

![Dashboards and reports, level 0](../diagrams/dashboards/l0-dashboards-and-reports.svg)

Three roles read dashboards; only the landlord asks for statements. Data in: the dashboard requests, the statement request body and the rows already in Postgres. Data out: dashboard JSON, a `fileId` (`202`), the signed URL and a `statement.monthly` notification. Postgres holds all the numbers and the `files` and `outbox` rows, storage holds the PDF bytes (private), Redis holds the worker job locks and carries the `file:ready` socket event.

## 4. Level 1 diagram

![Dashboards and reports, level 1](../diagrams/dashboards/l1-dashboards-and-reports.svg)

1. **Guard:** every dashboard and report route runs `generalLimiter`, `requireUser`, `requireMembership` (which answers `423 ORG_SUSPENDED` for a suspended organisation) and then `requireRole` for exactly one role.
2. **`DashboardsService`:** one `db.$tx(ctx, ...)` per request so Postgres row-level security sees `app.org_id`. Reads only.
3. **`ReportsService.queueStatement`:** checks the building or lease belongs to the organisation, then inserts the placeholder `files` row and the `pdf.render` outbox row in one transaction.
4. **`renderStatements` job:** claims `pdf.render` rows with `FOR UPDATE SKIP LOCKED`, builds the HTML, prints the PDF, stores it and fills in the `files` row. `deliverOutbox` explicitly ignores `pdf.render` rows (`type <> 'pdf.render'`), so the two jobs never fight over them.

## 5. Level 2 diagram

![Statement pipeline, level 2](../diagrams/dashboards/l2-statement-pipeline.svg)

The hard part is "slow work without a slow request" and "run once even if the cron fires twice".

- **Placeholder first.** The `files` row exists before the PDF does (`size_bytes = 0`, `sha256 = ''`). That gives the browser a `fileId` to poll. `FilesService.getFileSignedUrl` returns `{ status: 'rendering' }` while a `statement_pdf` file still has `sizeBytes === 0` or `sha256 === ''`, and the controller turns that into HTTP `202`.
- **Retries.** If rendering throws, the row goes back to `pending` with a back-off of 1 min, 5 min, 30 min, 2 h, 6 h; after 5 attempts it becomes `failed` and shows up on the admin health page. A row stuck in `processing` for more than 5 minutes (worker crashed) is put back by the same job.
- **Idempotent cron.** `monthlyStatements` first inserts the `statement.monthly` row with `ON CONFLICT ((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey' DO NOTHING` and the key `statement:<buildingId>:<YYYY-MM>`. If nothing was inserted it stops, so no orphan placeholder file and no second `pdf.render` row appear.
- **On-demand is not deduplicated.** Two clicks make two files and two jobs (proved by `statements.int.test.ts`).

## 6. Sequence diagrams

### 6.1 Main flow: generate a statement, render it, download it

```mermaid
sequenceDiagram
  autonumber
  participant B as Landlord browser (/l/reports)
  participant API as API (ReportsController -> ReportsService)
  participant DB as PostgreSQL
  participant W as Worker (renderStatements, every minute)
  participant P as Puppeteer + storage
  participant IO as Socket.io (user:<id>)

  B->>API: POST /api/reports/statements { buildingId, month }
  API->>API: generalLimiter, requireUser, requireMembership, requireRole('landlord'), validate()
  API->>DB: BEGIN $tx (app.org_id set)
  API->>DB: SELECT building WHERE id AND org_id (404 if missing)
  API->>DB: INSERT files (kind statement_pdf, size_bytes 0, sha256 '')
  API->>DB: INSERT outbox (type pdf.render, payload { fileId, buildingId, month })
  API->>DB: COMMIT
  API-->>B: 202 { data: { fileId } }

  loop every 1000 ms until ready (useStatementFileUrl)
    B->>API: GET /api/files/:fileId/url
    API->>DB: SELECT files (size_bytes = 0 or sha256 = '')
    API-->>B: 202 { data: { status: 'rendering' } }
  end

  W->>DB: claim pdf.render rows (FOR UPDATE SKIP LOCKED, status processing)
  W->>DB: load org (must be active), file, building, units, bills
  W->>P: renderBuildingStatementHtml -> page.pdf(A4) -> storage.save(private)
  W->>DB: UPDATE files SET size_bytes, sha256; outbox status done
  W->>IO: emit file:ready { fileId } to user:<uploader>
  IO-->>B: file:ready -> invalidate ['fileUrl', fileId]

  B->>API: GET /api/files/:fileId/url
  API-->>B: 200 { data: { url, expiresAt } } (signed, 300 s)
  B->>P: download PDF via signed URL
```

### 6.2 Failure and boundary paths

```mermaid
sequenceDiagram
  autonumber
  participant L as Landlord / other role
  participant API as API
  participant C as Cron (monthlyStatements)
  participant DB as PostgreSQL
  participant W as Worker (renderStatements)

  alt Building belongs to another organisation
    L->>API: POST /api/reports/statements { buildingId: foreign }
    API->>DB: SELECT building WHERE id AND org_id = mine
    API-->>L: 404 NOT_FOUND (nothing written)
  else Caretaker or tenant calls the route
    L->>API: POST /api/reports/statements
    API-->>L: 403 FORBIDDEN (requireRole)
  else Organisation is suspended
    L->>API: POST /api/reports/statements
    API-->>L: 423 ORG_SUSPENDED (requireMembership)
  end

  C->>DB: INSERT outbox statement.monthly ON CONFLICT (dedupeKey) DO NOTHING
  alt row inserted (first run)
    C->>DB: INSERT files placeholder + outbox pdf.render
  else conflict (second run, same month)
    C-->>C: return false, queue nothing
  end

  W->>DB: org status = suspended before render
  W->>DB: mark outbox done, no PDF (skipped)
```

## 7. Code walk

### Shared

- [packages/shared/src/api/dashboards.ts](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/dashboards.ts): `yearMonthSchema` (`YYYY-MM`, month 01 to 12), `landlordDashboardQuerySchema`, and the three response DTO schemas.
- [packages/shared/src/api/reports.ts](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/reports.ts): `createStatementRequestSchema` is a union of two strict objects (building + month, or lease + from/to with `from <= to` and real calendar dates). Mixed or extra fields are `400`.

### Dashboards (API)

- [apps/api/src/app.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts): mounts `/api/dashboard` and `/api/reports`.
- [apps/api/src/modules/dashboards/dashboards.routes.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/dashboards/dashboards.routes.ts): the guard chain, then `requireRole('landlord' | 'caretaker' | 'tenant')` per endpoint.
- [apps/api/src/modules/dashboards/dashboards.controller.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/dashboards/dashboards.controller.ts): passes `req.tenantCtx` and (for caretaker and tenant) `req.org.membershipId` to the service.
- [apps/api/src/modules/dashboards/dashboards.service.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/dashboards/dashboards.service.ts): `getLandlordDashboard`, `getCaretakerDashboard`, `getTenantDashboard`. Month helpers `shiftYearMonth` and `buildLastSixMonths` do the calendar maths without time zones; `getDhakaDateString` from [clock.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/lib/clock.ts) gives "today in Dhaka".

### Statements (API)

- [apps/api/src/modules/reports/reports.routes.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/reports/reports.routes.ts), [reports.controller.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/reports/reports.controller.ts): one route, `POST /statements`, landlord only, answers `202`.
- [apps/api/src/modules/reports/reports.service.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/reports/reports.service.ts): `queueStatement` builds the private `publicId` (`basamanager/<env>/org/<orgId>/statement_pdf/<fileId>`), verifies the building or lease, and writes `files` + `outbox` in one `$tx`.
- [apps/api/src/modules/files/files.service.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.ts) and [files.controller.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.controller.ts): `getFileSignedUrl` hides `statement_pdf` from caretakers and tenants (`404`) and returns `{ status: 'rendering' }` until the worker fills the row; the controller maps that to `202`.

### Worker

- [apps/worker/src/jobs/renderStatements.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/renderStatements.ts): schedule `* * * * *`, `runRenderStatements` claims up to 10 rows, one Chromium for the batch, per-row retry and back-off, `markDoneCas` (compare-and-set on the lock so a lost lock never double-finishes), `file:ready` emit.
- [apps/worker/src/jobs/monthlyStatements.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/monthlyStatements.ts): schedule `0 6 1 * *`, `getPreviousMonthString`, per-building transaction with the dedupe insert, writes a `job_runs` row.
- [apps/worker/src/pdf/pdf.service.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/pdf/pdf.service.ts) and [statement.template.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/pdf/statement.template.ts): `renderHtmlToPdf` (A4, 15 mm margins) and the two HTML templates.
- [apps/worker/src/jobs/deliverOutbox.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): skips `pdf.render` and delivers `statement.monthly` (title "Monthly statement ready (YYYY-MM)", link `/l/reports?statement=<fileId>&org=<orgId>`).

### Web

- [apps/web/src/lib/api/dashboards.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/dashboards.ts): three query hooks; the landlord hook uses `keepPreviousData` so switching month does not flash empty.
- [apps/web/src/pages/landlord/DashboardPage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/DashboardPage.tsx), [caretaker/TodayPage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/caretaker/TodayPage.tsx), [tenant/HomePage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx): the three screens.
- [apps/web/src/lib/api/reports.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/reports.ts) and [apps/web/src/pages/landlord/ReportsPage.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/ReportsPage.tsx): `useCreateStatement`, `useStatementFileUrl` (polls every 1000 ms while the answer is "rendering"; stops on ready or error).
- [apps/web/src/app/RealtimeProvider.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx): on `file:ready` invalidates `['fileUrl', fileId]` so the page does not wait for the next poll.

### What every figure means (exact SQL meaning)

All amounts are integer poisha. "Today" and "this month" are Asia/Dhaka dates (`getDhakaDateString`). All queries also carry `org_id = ctx.orgId` and are filtered a second time by row-level security.

| Role      | Figure                          | Exact meaning                                                                                                                                                 |
| --------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Landlord  | `billedPoisha`                  | `SUM(total_poisha)` of bills with `period_month` = selected month and `status IN (issued, partially_paid, paid)`. Draft and void bills are never counted.     |
| Landlord  | `collectedPoisha`               | `SUM(paid_poisha)` of **those same bills**. It follows the bill's month, not the day the money arrived.                                                       |
| Landlord  | `outstandingPoisha`             | `SUM(total_poisha) - SUM(paid_poisha)` over **all** bills with `status IN (issued, partially_paid)`, any month. It does not change when you change the month. |
| Landlord  | `overdueCount`                  | Count of bills with `status IN (issued, partially_paid)` and `due_date < today (Dhaka)`.                                                                      |
| Landlord  | `occupancy`                     | `totalUnits` = units with `archived_at IS NULL`; `occupiedUnits` = those that have at least one lease in `active` or `notice`. Also "now", not per month.     |
| Landlord  | `openRequests`                  | Maintenance requests in `open`, `assigned` or `in_progress`, grouped by priority (`urgent`, `normal`, `low`) plus `total`.                                    |
| Landlord  | `history`                       | The six months ending at the selected month, oldest first. Same sums as billed and collected, zero-filled.                                                    |
| Caretaker | `readingsMissing`               | Non-archived `submeter` units in the caretaker's buildings that have a live lease and **no** `meter_readings` row for the current Dhaka month.                |
| Caretaker | `pendingClaims`                 | Payments with `status = pending_claim` on leases whose unit is in the caretaker's buildings.                                                                  |
| Caretaker | `myRequests`                    | Open requests in those buildings with `assigned_to` = the caretaker's membership, ordered `priority desc`, then `created_at asc`.                             |
| Tenant    | `dues.totalPoisha`, `billCount` | Sum of `total - paid` and count of `issued` / `partially_paid` bills on the tenant's live leases (`active` or `notice`).                                      |
| Tenant    | `dues.nextDueDate`, `overdue`   | The earliest `due_date` among those bills; `overdue` = that date is before today (Dhaka).                                                                     |
| Tenant    | `latestNotice`                  | Newest notice in the tenant's building(s): not deleted, not expired, pinned first, then newest. `null` if none.                                               |
| Tenant    | `openRequests`                  | Open requests on the tenant's live leases, newest first.                                                                                                      |

**Worked example** (from `apps/api/test/dashboards/world.ts`, clock pinned to 2026-03-20, month `2026-03`). Bills: L1 Mar 1,500,000 issued; L2 Mar 1,200,000 with 500,000 paid; L3 Mar 800,000 paid; L4 Mar 1,000,000 issued; L5 Mar 999,999 void; L6 Mar 700,000 draft; L1 Feb 1,500,000 with 400,000 paid.

- billed = 1,500,000 + 1,200,000 + 800,000 + 1,000,000 = **4,500,000** (void and draft left out).
- collected = 0 + 500,000 + 800,000 + 0 = **1,300,000**.
- outstanding = (Feb L1 1,100,000) + (Mar L1 1,500,000) + (Mar L2 700,000) + (Mar L4 1,000,000) = **4,300,000**; the fully paid L3 bill adds nothing.
- overdue = Feb L1 (due 02-10), Mar L1 and Mar L2 (due 03-10) = **3**; Mar L4 is due 03-25.
- occupancy = 5 of 6 (U7 is archived, U5's lease has ended).

The demo seed ([apps/api/prisma/seed.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/seed.ts), asserted in [seed.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/seed.int.test.ts)) gives the owner the same kind of check on real-looking data: for `landlord@demo.test` in March 2026, billed 13,986,000, collected 2,576,000, outstanding 13,178,000, overdue 2, occupancy 8 of 10, open requests 2 urgent + 1 normal; for `tenant2@demo.test`, dues 2,316,000 over 2 bills, next due 2026-02-10, overdue.

## 8. Where the data lives

| Data                               | Where                                                                                                                            | Who can read / write                            | Protection                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------ |
| Dashboard numbers                  | Nowhere: computed per request from `bills`, `units`, `leases`, `meter_readings`, `payments`, `maintenance_requests`, `notices`   | Landlord, caretaker, tenant for their own scope | RLS `org_isolation` plus the service filters; `requireRole` per endpoint |
| Statement placeholder and metadata | `files` row: `kind = 'statement_pdf'`, `size_bytes`, `sha256`, `public_id`, `uploaded_by` (null for cron statements)             | Landlord (and worker)                           | RLS on `files`; caretaker and tenant get `404`                           |
| Statement PDF bytes                | Storage: Cloudinary `authenticated` raw, or local disk in dev/test, under `basamanager/<env>/org/<orgId>/statement_pdf/<fileId>` | Only through a 300 s signed URL                 | Never public; signed after a permission check                            |
| Render job                         | `outbox` row `type = 'pdf.render'` with `status`, `attempts`, `next_attempt_at`, `locked_at`, `last_error`                       | Worker (API inserts only)                       | `bm_app` has `INSERT` only; see [data map](/overview/data-map)           |
| Monthly mail                       | `outbox` row `type = 'statement.monthly'`, `payload.dedupeKey`                                                                   | Worker                                          | Partial unique index on `payload->>'dedupeKey'`                          |
| Cron history                       | `job_runs` row `monthlyStatements` (`details`: month, buildings evaluated, statements queued)                                    | Worker; admin sees it in health                 | No money in `details`                                                    |
| Browser cache                      | TanStack Query keys `landlordDashboard(month)`, `caretakerDashboard()`, `tenantDashboard()`, `fileUrl(fileId)`                   | The signed-in user's browser                    | Short-lived signed URL; in-memory only                                   |

## 9. Data lifecycle

- **Dashboards** have no data of their own, so there is nothing to delete. They change the moment the underlying rows change, and they stop being reachable when the membership ends or the organisation is suspended (`423`).
- **Statement files** are normal `files` rows. A statement is created `size_bytes = 0`, filled once by the worker, and never edited again. There is no "delete statement" action in V14. They follow the generic file rules in [data lifecycle & deletion](/concepts/data-lifecycle-and-deletion), which V15 completes.
- **Outbox rows** (`pdf.render`, `statement.monthly`) are not cleaned up by any job yet: `retention.ts` currently covers documents only and logs that tokens, sessions and done outbox rows are "not in V13". A `failed` row stays visible on the admin health page.
- **Suspended organisation:** no new on-demand statement (`423`), cron skips it, and a `pdf.render` row already queued is not claimed (it stays `pending`, the file stays a placeholder) and renders after reactivation. After reactivation the next monthly run covers only the then-previous month: a month missed while suspended is not back-filled.
- **Ended lease:** the tenant dashboard looks only at live leases (`active`, `notice`), so a tenant whose lease ended sees the empty dashboard.

## 10. Edge cases & failure modes

| Case                                                           | What happens                                                                                                                                                                                                                                                                                      | Where                                                       | Proven by                                                                                                                    |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Draft and void bills                                           | Never counted in billed, collected, outstanding or overdue                                                                                                                                                                                                                                        | `dashboards.service.ts` status filters                      | `landlord.int.test.ts` "March 2026 figures equal the hand-computed sums"                                                     |
| Month with no bills                                            | Zeros and a six-item history, not an error                                                                                                                                                                                                                                                        | `history` zero-fill                                         | `landlord.int.test.ts` "a month with no bills returns zeros"                                                                 |
| Bad `month` (`2026-13`, `2026-3`, `march`, `2026-03-01`)       | `400 VALIDATION_FAILED`                                                                                                                                                                                                                                                                           | `yearMonthSchema`                                           | `landlord.int.test.ts` (`it.each` month values)                                                                              |
| Month omitted near midnight                                    | Uses the Dhaka month, not the UTC month                                                                                                                                                                                                                                                           | `getDhakaDateString(clock.now())`                           | `landlord.int.test.ts` "month omitted = the current Asia/Dhaka month"; year-boundary history in `dashboards.service.test.ts` |
| Other organisation's data                                      | Never counted; using another org's `X-Org-Id` is `404`                                                                                                                                                                                                                                            | RLS + `requireMembership`                                   | `landlord.int.test.ts` "another org's data is never counted" and "using another org's X-Org-Id is 404"                       |
| Wrong role (caretaker on landlord route, etc.)                 | `403 FORBIDDEN`; signed out is `401`                                                                                                                                                                                                                                                              | `requireRole`                                               | roles tests in `landlord`, `caretaker` and `tenant` `.int.test.ts`                                                           |
| Caretaker with no assigned building                            | All zeros and an empty list without running the other queries                                                                                                                                                                                                                                     | `getCaretakerDashboard` early return                        | `dashboards.service.test.ts` "returns zeroed caretaker dashboard"                                                            |
| Caretaker sees only own buildings                              | Counts for the other building never leak                                                                                                                                                                                                                                                          | `buildingId in assigned` filters                            | `caretaker.int.test.ts` "ct2 ... never sees B1 numbers"                                                                      |
| Reading entered                                                | The unit drops out of `readingsMissing` immediately                                                                                                                                                                                                                                               | `meterReadings: none`                                       | `caretaker.int.test.ts` "a unit that gets its reading drops out"                                                             |
| Tenant with no live lease                                      | `200` with zero dues and `latestNotice: null`                                                                                                                                                                                                                                                     | early return                                                | `tenant.int.test.ts` "no live lease gets an empty dashboard"                                                                 |
| Deleted, expired or other-building notice                      | Not shown as `latestNotice`                                                                                                                                                                                                                                                                       | notice filters                                              | `tenant.int.test.ts` "t1 ... latest notice"                                                                                  |
| Statement for a foreign or unknown building/lease              | `404 NOT_FOUND`, nothing written                                                                                                                                                                                                                                                                  | `queueStatement` lookup inside the `$tx`                    | `statements.int.test.ts` "another organisation's building or lease is 404"                                                   |
| Malformed statement body (both shapes, bad dates, `from > to`) | `400 VALIDATION_FAILED`, no job                                                                                                                                                                                                                                                                   | `createStatementRequestSchema`                              | `statements.int.test.ts` validation `it.each`                                                                                |
| Two statement clicks                                           | Two files, two jobs (by design)                                                                                                                                                                                                                                                                   | no dedupe on demand                                         | `statements.int.test.ts` "two requests make two files"                                                                       |
| Download before the worker finished                            | `202 rendering`, then `200` signed URL                                                                                                                                                                                                                                                            | `getFileSignedUrl`                                          | `statement-download.int.test.ts`                                                                                             |
| Caretaker or tenant requests a statement                       | `403` on the route (and `404` on the file URL)                                                                                                                                                                                                                                                    | `requireRole`, file permission check                        | `statements.int.test.ts` "caretaker 403, tenant 403, anonymous 401"                                                          |
| Cron fires twice for one month                                 | Second run queues nothing                                                                                                                                                                                                                                                                         | dedupe insert `ON CONFLICT DO NOTHING`                      | `monthly-statements.int.test.ts` "is idempotent"                                                                             |
| Run on 1 January                                               | Reports December of the previous year                                                                                                                                                                                                                                                             | `getPreviousMonthString`                                    | `monthly-statements.int.test.ts` "January run reports December"; `monthlyStatements.test.ts`                                 |
| Mail link to the PDF                                           | The payload carries `fileId` and the link `/l/reports?statement=<fileId>&org=<orgId>`; the page switches to that organisation (if the user is a member), polls that file and shows Download PDF                                                                                                   | `monthlyStatements.ts`, `ReportsPage.tsx`                   | `monthly-statements.int.test.ts` (payload and link); `ReportsPage.test.tsx` "?statement=&lt;fileId&gt;"                      |
| Statement queued, org suspended, then reactivated              | The row is not claimed while suspended, then rendered; the download works                                                                                                                                                                                                                         | claim query filters `organizations.status = 'active'`       | `statement-download.int.test.ts` "review S4"; `renderStatements.test.ts`                                                     |
| Two bills for one unit in a month                              | Money is summed; tenant names and statuses are both listed in the building statement row                                                                                                                                                                                                          | `renderStatements.ts` `joinUnique`                          | `renderStatements.test.ts` "two bills of one unit"                                                                           |
| Archived building or suspended org                             | Skipped by the cron                                                                                                                                                                                                                                                                               | `archivedAt: null`, `org.status: 'active'`                  | `monthly-statements.int.test.ts` "queues one statement per active, non-archived building"                                    |
| Suspended after the row was claimed                            | The row is released back to `pending` (`releaseCas`), no attempt is counted; it is rendered after reactivation                                                                                                                                                                                    | `prepared.defer` in `runRenderStatements`                   | `renderStatements.test.ts` "puts a row back to pending (not done) when its org was suspended after the claim"                |
| Render fails 5 times                                           | The outbox row becomes `failed` and the 0-byte placeholder file is soft-deleted (`deleted_at`), so `GET /files/:id/url` answers `404` and the page shows "Could not prepare statement PDF." instead of polling forever. A lock that goes stale on the 5th attempt is not covered by this clean-up | `catch` block in `runRenderStatements`                      | `statement-download.int.test.ts` "exhausts its attempts retires the placeholder"; `ReportsPage.test.tsx` "retired (404)"     |
| Org suspended, landlord asks for statement                     | `423 ORG_SUSPENDED`                                                                                                                                                                                                                                                                               | `createRequireMembership`                                   | `statements.int.test.ts` "a suspended org gets 423"                                                                          |
| Worker crash during render, render error                       | Lock expires after 5 min and the row is retried with back-off; after 5 attempts it is `failed`. The happy path is tested; the retry branches are not covered by a dedicated test                                                                                                                  | stale-lock reset and `catch` block in `runRenderStatements` | happy path: `renderStatements.test.ts` "renders a building statement PDF ..."                                                |

## 11. Security

- **Tenant isolation twice:** every dashboard query filters by `org_id` in code and runs in a transaction where Postgres RLS enforces the same rule. Another organisation's id in `X-Org-Id` is `404`, never its numbers.
- **Least scope per role:** the caretaker query starts from `caretaker_buildings`; the tenant query starts from `lease_tenants`. Neither can ask for another building or lease because there is no id parameter to tamper with.
- **No query injection:** the only user input is `month` (regex-validated) and the statement body (Zod strict union with UUIDs and calendar dates).
- **PDFs are private:** `authenticated` storage, a signed URL that expires in 300 seconds, a permission check first, and `404` (not `403`) for roles that may not know the file exists.
- **HTML injection in PDFs:** organisation, building and tenant names are escaped by `escapeHtml` in `statement.template.ts` before Chromium renders them (unit-tested in `statement.template.test.ts`).
- **Headless Chrome** runs in the worker only, never in the API.

## 12. Concepts used

- [PDF generation](/concepts/pdf-generation) (updated in V14 for statements).
- [Notification pipeline (outbox)](/concepts/notification-pipeline-outbox): `pdf.render` and `statement.monthly` are outbox rows.
- [Background jobs & cron](/concepts/background-jobs): `lock:job:<name>` Redis locks, `SKIP LOCKED` claiming, retries and back-off.
- [Idempotency](/concepts/idempotency): the `dedupeKey` unique index.
- [Dates & time zones](/concepts/dates-and-timezones): "this month" and "overdue" in Asia/Dhaka.
- [Money as integers](/concepts/money-and-rounding): every figure is poisha.
- [Multi-tenancy & RLS](/concepts/multi-tenancy-and-rls), [Authorization](/concepts/authorization), [File uploads & signed URLs](/concepts/file-uploads-and-signed-urls), [Real-time with Socket.io](/concepts/realtime-socketio) (`file:ready`).

New to the owner: **polling a `202` until a background job finishes** (the browser keeps asking, the server answers "not yet" without an error) and **headless Chrome as a PDF printer**. Both are explained in the PDF concept page.

## 13. Tests

| Layer       | File                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Proves                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit (API)  | [dashboards.service.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/dashboards/dashboards.service.test.ts), [reports.service.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/reports/reports.service.test.ts)                                                                                                                                                                                                                           | Month maths across a year boundary, priority buckets, empty caretaker/tenant, queueing in one transaction, 404 without writes                                    |
| Integration | [landlord.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/dashboards/landlord.int.test.ts), [caretaker.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/dashboards/caretaker.int.test.ts), [tenant.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/dashboards/tenant.int.test.ts)                                                                                                                                 | Hand-computed figures on a shared world ([world.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/dashboards/world.ts)), scope and role checks |
| Integration | [statements.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/reports/statements.int.test.ts), [statement-download.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/reports/statement-download.int.test.ts), [monthly-statements.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/reports/monthly-statements.int.test.ts)                                                                                            | Queueing, validation, 202 to 200, idempotent monthly cron                                                                                                        |
| Integration | [seed.int.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/seed.int.test.ts)                                                                                                                                                                                                                                                                                                                                                                                                    | Demo seed matches the hand-computed dashboards                                                                                                                   |
| Worker unit | [renderStatements.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/renderStatements.test.ts), [monthlyStatements.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/monthlyStatements.test.ts), [statement.template.test.ts](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/pdf/statement.template.test.ts)                                                                                                              | Render, store, `file:ready`, suspended skip, escaping                                                                                                            |
| Web         | [DashboardPage.test.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/DashboardPage.test.tsx), [ReportsPage.test.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/ReportsPage.test.tsx), [TodayPage.test.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/caretaker/TodayPage.test.tsx), [HomePage.test.tsx](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.test.tsx) | Screens render the figures and the generate-then-download flow                                                                                                   |
| E2E         | [dashboards.spec.ts](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/dashboards.spec.ts), [reports.spec.ts](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/reports.spec.ts)                                                                                                                                                                                                                                                                                                    | Browser flows for all three dashboards and for downloading both statement types                                                                                  |

Run: `pnpm db:up`, then `pnpm test:int -- dashboards reports` (integration), `pnpm test` (unit, including the worker and web), `pnpm test:e2e -- dashboards reports` (browser).

## 14. Try it yourself

1. `pnpm db:up && pnpm dev`, sign in as `landlord@demo.test` (the password is in the seed file). On `/l` check billed 13,986,000 poisha and occupancy 8 of 10 for March 2026 against the seed.
2. Change the month on the dashboard and watch the Network tab: outstanding and occupancy do not move, billed and collected do.
3. Open `/l/reports`, generate a building statement. Watch `GET /api/files/:id/url` answer `202` and then `200`.
4. Sign in as `caretaker@demo.test` and as `tenant2@demo.test` and compare their figures with section 7.
5. **Break it:** in `dashboards.service.ts` add `'draft'` to the `status` list of the monthly `groupBy`, run `landlord.int.test.ts`, and watch "March 2026 figures equal the hand-computed sums" fail on `billedPoisha` (4,500,000 becomes 5,200,000). Revert afterwards.

## 15. Self-check

1. **Why is "collected" for March not "all payments received in March"?**
   <details><summary>Show answer</summary>

   It is `SUM(paid_poisha)` of the bills whose `period_month` is March. A payment made in April for a March bill still counts for March, and a March payment against a February bill counts for February.
   </details>

2. **Which figures change when you pick another month, and which never do?**
   <details><summary>Show answer</summary>

   `billedPoisha`, `collectedPoisha` and `history` follow the month. `outstandingPoisha`, `overdueCount`, `occupancy` and `openRequests` are "right now" numbers (proved by the "another month" test).
   </details>

3. **What happens if a landlord clicks Generate twice?**
   <details><summary>Show answer</summary>

   Two `files` rows and two `pdf.render` outbox rows, so two PDFs. On-demand requests are deliberately not deduplicated. Only the monthly cron is.
   </details>

4. **What does `GET /api/files/:id/url` return for a statement the worker has not finished, and why not `404`?**
   <details><summary>Show answer</summary>

   `202 { data: { status: 'rendering' } }`. The row exists from the start with `size_bytes = 0` and `sha256 = ''`, and the page keeps polling every second (or gets `file:ready`) until the URL is ready.
   </details>

5. **What happens if the monthly cron runs twice on the 1st?**
   <details><summary>Show answer</summary>

   The first `INSERT ... ON CONFLICT DO NOTHING` on `statement:<buildingId>:<month>` succeeds; the second inserts zero rows, so the job returns before creating a file or `pdf.render` row.
   </details>

6. **What happens if the worker crashes in the middle of rendering?**
   <details><summary>Show answer</summary>

   The row stays `processing` with a `locked_at`. After 5 minutes the next run resets it (the attempt is counted); after five failures it becomes `failed` and the admin health page lists it. The placeholder file keeps answering `202`.
   </details>

7. **What happens if the organisation is suspended while a `pdf.render` row is waiting?**
   <details><summary>Show answer</summary>

   `runRenderStatements` checks the organisation status first; for a suspended one it marks the row done without rendering. The file stays a placeholder, and nothing is back-filled on reactivation.
   </details>

8. **Why can a caretaker not download a statement even with its `fileId`?**
   <details><summary>Show answer</summary>

   `getFileSignedUrl` treats `statement_pdf` as a landlord-only kind for caretakers and answers `404 NOT_FOUND`, so the file's existence is not revealed.
   </details>
