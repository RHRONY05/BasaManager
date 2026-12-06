# Notices

> Building announcements posted by landlords and assigned caretakers, scoped to each building's active-lease tenants, with pinned ordering, optional Dhaka expiry, live Socket.io updates, and multi-channel outbox delivery. Written in task V13 (story N5) from the code and tests on this branch. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

Building notices let staff broadcast announcements (water tank cleaning, lift maintenance, generator testing) to a specific building without spamming unrelated buildings or former tenants:

1. **Building-scoped visibility**: Landlords see notices across all buildings in their organisation; caretakers only see (and post/edit) notices for buildings they are assigned to via `caretaker_buildings`; tenants only see notices for buildings where they hold an `active` or `notice` lease (`resolveVisibleBuildingIds`).
2. **Pinned first & expiry filtering**: `GET /api/notices` hides soft-deleted notices (`deletedAt !== null`) and expired notices (`expiresAt <= clock.now()`), and sorts results with `pinned` notices first, then newest (`createdAt desc, id desc`) with keyset cursor pagination.
3. **Instant live refresh + async fan-out**: Creating a notice in `NoticesService.createNotice` writes the `notices` row and a single `notice.posted` `outbox` row in the same `$tx`, then calls `emitNoticePosted(buildingId, noticeId)` after commit so connected browsers in `building:<id>` refetch `['notices']` immediately while `runDeliverOutbox` expands live-lease tenants into in-app notifications, emails, and Web Push.
4. **Landlord-only deletion**: Caretakers can post, edit, and pin/unpin notices in their assigned buildings, but **cannot delete** them (`403 FORBIDDEN` for an assigned caretaker, `404 NOT_FOUND` for an unassigned caretaker; delete menu item hidden in UI). Only landlords can soft-delete (`deletedAt = clock.now()`).

Story from `.agent/01-PRODUCT.md`:

- **N5**: Landlord or assigned caretaker posts a notice to a building (optionally pinned, with optional expiry); tenants of that building receive it across their enabled notification channels.

### UI snapshots

Captured by [capture-v13-screenshots.spec.ts](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/capture-v13-screenshots.spec.ts):

- **Landlord notices page** (`/l/notices`):
  ![Landlord notices desktop light](/screenshots/notices/landlord-notices-1440-light.png)
  - Mobile variants: [390px light](/screenshots/notices/landlord-notices-390-light.png) · [390px dark](/screenshots/notices/landlord-notices-390-dark.png) · [360px dark](/screenshots/notices/landlord-notices-360-dark.png)
- **Tenant home pinned notice card** (`/t`):
  ![Tenant home pinned notice desktop light](/screenshots/notices/tenant-home-notice-1440-light.png)
  - Mobile variants: [390px light](/screenshots/notices/tenant-home-notice-390-light.png) · [390px dark](/screenshots/notices/tenant-home-notice-390-dark.png) · [360px dark](/screenshots/notices/tenant-home-notice-360-dark.png)
- **Tenant notices feed** (`/t/notices`):
  ![Tenant notices desktop light](/screenshots/notices/tenant-notices-1440-light.png)
  - Mobile variants: [390px light](/screenshots/notices/tenant-notices-390-light.png) · [390px dark](/screenshots/notices/tenant-notices-390-dark.png) · [360px dark](/screenshots/notices/tenant-notices-360-dark.png)

## 2. Explain it in 2 minutes

> "When a building's water pump is off on Sunday, the landlord or that building's caretaker opens Notices, picks the building, enters a title and message, optionally sets an expiry date and toggles 'Pin to top', and clicks Post.
>
> On the server, we verify two things inside one PostgreSQL transaction: the building belongs to this organisation and isn't archived, and if the caller is a caretaker, they are actually assigned to that building in `caretaker_buildings`. Then we insert the `notices` row and **one** `notice.posted` row into the `outbox` table inside the same transaction. We don't loop over 40 tenants inside the HTTP request—one outbox row keeps posting fast and atomic.
>
> The moment the transaction commits, the API emits `notice:posted` to the Socket.io room `building:<id>`. Any tenant with the app open on `/t` or `/t/notices` invalidates their `['notices']` query cache and sees the new pinned notice appear without refreshing. Meanwhile, every 15 seconds the background worker claims the `notice.posted` outbox row, looks up every active-membership tenant on an `active` or `notice` lease in that building, checks each tenant's per-channel notification preferences, writes in-app notifications, fires `notification:new` for the unread bell, and sends React Email and VAPID Web Push.
>
> Caretakers can edit or pin notices in their assigned buildings, but only the landlord can delete a notice—soft-setting `deleted_at` so it disappears everywhere immediately. Tenants whose leases have ended stop seeing building notices altogether."

## 3. Level 0 diagram

![Building Notices, level 0](../diagrams/notices/l0-notices.svg)

Data in: Staff notice form payloads (`buildingId`, `title`, `body`, `pinned`, optional `expiresAt`) and tenant/staff `GET /api/notices` feed queries.
Data out: Pinned-first `NoticeDto` pages, `notice:posted` Socket.io invalidations, `notification:new` bell updates, React Email messages, and VAPID Web Push alerts.
Postgres stores `notices`, `outbox`, `notifications`, and `notification_preferences`; Redis transports Socket.io pub/sub frames and holds the worker `deliverOutbox` job lock.

## 4. Level 1 diagram

![Building Notices, level 1: Role Scope, Outbox & Visibility](../diagrams/notices/l1-notices.svg)

Every request flows through four stages:

1. **Auth & Role Guard**: `createNoticesRoutes` applies `generalLimiter`, `requireUser`, and `requireMembership`, then gates `POST` and `PATCH` with `requireRole('landlord', 'caretaker')`. `DELETE /:id` delegates role checking to `NoticesService.deleteNotice` so an unassigned caretaker receives `404 NOT_FOUND` instead of learning that the notice exists, while an assigned caretaker or tenant receives `403 FORBIDDEN`.
2. **Building Scope (`resolveVisibleBuildingIds`)**: Landlords get `null` (all org buildings); caretakers read `caretaker_buildings`; tenants read `lease_tenants` where `lease.status IN ('active', 'notice')`. Filtering by a `buildingId` outside the caller's visible set returns an empty list (`200`) rather than `404`.
3. **Notice CRUD & Visibility Filter**: Reads filter `deletedAt: null` and `OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]` using `clock.now()`. Writes validate that any `expiresAt` string is strictly in the future of `clock.now()`.
4. **Response & Socket Room**: Only `POST /api/notices` writes an outbox event (`notice.posted`) and emits `emitNoticePosted(dto.buildingId, dto.id)`. Edits (`PATCH`) and soft-deletes (`DELETE`) update the database row only.

## 5. Level 2 diagram

![Notice Delivery, level 2: Post -> Outbox -> Worker Fan-Out -> Channels](../diagrams/notices/l2-notice-delivery.svg)

Inside `NoticesService.createNotice` ([`notices.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notices/notices.service.ts)) and `deliverOutbox` ([`deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts)):

1. **Single-Row Transactional Enqueue**: `createNotice` inserts the `Notice` row and calls `tx.outboxMessage.createMany` with `{ orgId, type: 'notice.posted', payload: { noticeId, buildingId, buildingName, title, body } }` inside `db.$tx`.
2. **Immediate Socket Refresh**: After `$tx` commits, `emitNoticePosted(dto.buildingId, dto.id)` sends `notice:posted` to `building:<buildingId>`. On the frontend, [`RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx) auto-joins `building:<id>` rooms for every building returned by `GET /api/buildings` and invalidates `['notices']` when `notice:posted` arrives.
3. **Worker Building Expansion**: `runDeliverOutbox` claims pending rows every 15 seconds via `FOR UPDATE SKIP LOCKED`. For `case 'notice.posted'`, `resolveDeliveryPlan` verifies the notice in `effectiveOrgId` (`tx.notice.findFirst`), queries `tx.lease.findMany({ where: { orgId: effectiveOrgId, status: { in: ['active', 'notice'] }, unit: { buildingId } } })`, keeps tenants with `membership.status === 'active'` and `user.deletedAt === null`, and deduplicates by `userId` (`dedupeRecipients`).
4. **Channel Fan-Out**: For each recipient, `resolvePreferences` evaluates `notice.posted` across `in_app`, `email`, and `push`. In-app `notifications` rows (link `/t/notices`, body truncated to 160 chars) commit first with a compare-and-set `_delivery` checkpoint, then `notification:new` emits via Redis Emitter (the worker no longer emits `notice:posted`; only the API does after commit), then React Email (`GenericNotificationEmail`, badge `'Building Notice'`) sends over SMTP, and Web Push runs best-effort.

## 6. Sequence diagrams

### 6.1 Main flow: Landlord/caretaker posts a notice -> live home + bell + email/push

```mermaid
sequenceDiagram
  autonumber
  participant S as Staff Browser (/l/notices or /c/notices)
  participant API as Express API (NoticesController -> NoticesService)
  participant DB as PostgreSQL (notices & outbox)
  participant IO as Socket.io Server (building:<id>)
  participant W as Worker (runDeliverOutbox)
  participant T as Tenant Browser (/t or /t/notices)

  S->>API: POST /api/notices { buildingId, title, body, pinned, expiresAt? }
  API->>DB: BEGIN $tx (set app.org_id, app.user_id, app.role)
  API->>DB: SELECT building (active) + caretaker_buildings check (if caretaker)
  API->>DB: INSERT INTO notices (...) RETURNING *
  API->>DB: tx.outboxMessage.createMany({ type: 'notice.posted', payload })
  API->>DB: COMMIT
  API->>IO: emitNoticePosted(buildingId, noticeId) -> room building:<buildingId>
  API-->>S: 201 Created { data: NoticeDto }

  IO-->>T: notice:posted { noticeId }
  T->>T: queryClient.invalidateQueries(['notices']) -> refetch GET /api/notices

  Note over W,DB: Every 15s (deliverOutbox)
  W->>DB: Claim outbox row (FOR UPDATE SKIP LOCKED)
  W->>DB: Query leases (status IN active, notice) in building -> dedupe active tenants
  W->>DB: CAS _delivery + INSERT INTO notifications (link '/t/notices')
  W->>IO: Redis Emitter -> notification:new (user:<id>)
  W->>W: Send GenericNotificationEmail (SMTP) + VAPID Web Push per user prefs
  W->>DB: CAS UPDATE outbox SET status = 'done'
```

### 6.2 Role boundary & failure path: Caretaker delete vs. unassigned building vs. past expiry

```mermaid
sequenceDiagram
  autonumber
  participant C as Caretaker Browser
  participant API as NoticesController -> NoticesService
  participant DB as PostgreSQL (RLS)

  alt Assigned caretaker tries DELETE /api/notices/:id
    C->>API: DELETE /api/notices/:id
    API->>DB: SELECT notice WHERE id = :id AND org_id = :orgId AND deleted_at IS NULL
    API->>DB: SELECT caretaker_buildings WHERE membership_id = :mId AND building_id = :bId
    DB-->>API: Assignment found
    API-->>C: 403 FORBIDDEN ("Caretakers cannot delete notices")
  else Unassigned caretaker tries POST / PATCH / DELETE
    C->>API: POST / PATCH / DELETE for another building's notice
    API->>DB: SELECT caretaker_buildings ...
    DB-->>API: null (not assigned)
    API-->>C: 404 NOT_FOUND (does not leak existence)
  else Past expiresAt on POST or PATCH
    C->>API: POST /api/notices { expiresAt: <past ISO> }
    API->>API: parseFutureExpiry(expiresAt, clock.now())
    API-->>C: 400 VALIDATION_FAILED (details: [{ path: 'expiresAt' }])
  end
```

## 7. Code walk

### Shared contracts & OpenAPI

- [`packages/shared/src/api/notices.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/notices.ts): Defines `noticeDtoSchema`, `listNoticesQuerySchema`, `createNoticeRequestSchema` (`title` 3–120 chars, `body` 1–5000 chars, `pinned` default `false`, strict ISO-8601 datetime with offset for `expiresAt`), `updateNoticeRequestSchema`, and `deleteNoticeResponseSchema`.
- [`scripts/openapi.mjs`](https://github.com/RHRONY05/BasaManager/blob/main/scripts/openapi.mjs): Registers `/api/notices` (`GET`, `POST`) and `/api/notices/{id}` (`PATCH`, `DELETE`) into `docs/reference/openapi.json`.

### Express API & Socket.io

- [`apps/api/src/app.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts): Mounts `createNoticesRoutes` at `/api/notices` behind `requestId`, HTTP logger, `helmet`, JSON body parser (100 kB limit), `cookieParser`, and `createCsrfMiddleware`.
- [`apps/api/src/modules/notices/notices.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notices/notices.routes.ts): Applies `generalLimiter`, `createRequireUser`, and `createRequireMembership`; uses `requireRole('landlord', 'caretaker')` on `POST` and `PATCH`; passes `DELETE /:id` to controller/service so unassigned caretakers receive `404` instead of `403`.
- [`apps/api/src/modules/notices/notices.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notices/notices.controller.ts): Reads validated query/body (`getValidated`), calls `NoticesService`, returns `{ data, page: { nextCursor } }` on list, `201 { data }` on create, `200 { data }` on update/delete.
- [`apps/api/src/modules/notices/notices.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notices/notices.service.ts):
  - `resolveVisibleBuildingIds`: Landlord → `null` (all org buildings); caretaker → `caretaker_buildings`; tenant → `lease_tenants` with `lease.status IN ('active', 'notice')`.
  - `listNotices`: Filters `deletedAt: null` and `OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]` (`clock.now()`), implements pinned-first keyset cursor pagination (`orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]`), and fetches `limit + 1` rows.
  - `createNotice`: Verifies non-archived building and caretaker assignment, inserts `Notice` and one `notice.posted` `OutboxMessage` in one `$tx`, then calls `emitNoticePosted(dto.buildingId, dto.id)`.
  - `updateNotice`: Verifies active notice (`deletedAt: null`) and caretaker assignment, updates provided fields, validates `expiresAt` if string (allows `null` to clear expiry).
  - `deleteNotice`: Rejects tenants (`403`), looks up notice, checks caretaker building assignment first (`404` if unassigned, `403` if assigned), and sets `deletedAt: clock.now()` for landlords.
- [`apps/api/src/realtime/io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) & [`apps/api/src/realtime/emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts): `canJoinRoom` authorizes `room:join` for `type: 'building'` across landlord (any org building), caretaker (`caretaker_buildings`), and tenant (`active`/`notice` lease in that building); `emitNoticePosted` emits `notice:posted` to `building:<buildingId>`.

### Background worker & seed

- [`apps/worker/src/jobs/deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): `case 'notice.posted'` verifies the notice in `effectiveOrgId`, resolves deduplicated active-membership tenants on `active`/`notice` leases in that building, writes in-app `notifications` with link `/t/notices`, emits `notification:new` + `notice:posted`, and sends email/Web Push per user preferences.
- [`apps/worker/src/emails/render.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/emails/render.ts): Maps `'notice.posted'` to `GenericNotificationEmail` with badge `'Building Notice'` and `'Read Notice'` CTA pointing to `/t/notices`.
- [`apps/api/prisma/seed.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/seed.ts): Seeds 2 demo notices through `NoticesService.createNotice` (one pinned in Rahman Villa, one 14-day expiring notice in Rahman Tower).

### Frontend PWA

- [`apps/web/src/lib/api/keys.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/keys.ts) & [`apps/web/src/lib/api/notices.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/notices.ts): `useNotices` (`useInfiniteQuery` with `keepPreviousData`), `useCreateNotice`, optimistic `useUpdateNotice` (rolls back `onError`), and `useDeleteNotice`.
- [`apps/web/src/app/RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx): Joins `building:<id>` for each building returned by `useQuery` on `/api/buildings` and invalidates `['notices']` on `notice:posted`.
- [`apps/web/src/components/domain/NoticeCard.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/NoticeCard.tsx) & [`NoticeComposer.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/NoticeComposer.tsx): Card displays pinned badge, building/unit count, author/date, expiry label, and role-gated overflow menu (`canEdit`, `canDelete`); composer converts `<input type="date">` to `YYYY-MM-DDT23:59:59+06:00` (Asia/Dhaka end of day) and validates against `createNoticeRequestSchema` / `updateNoticeRequestSchema`.
- [`apps/web/src/pages/landlord/NoticesPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/NoticesPage.tsx) & [`apps/web/src/pages/caretaker/NoticesPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/caretaker/NoticesPage.tsx): Staff page with building filter chips, desktop side-by-side composer (`lg:grid`), mobile create dialog (`new-notice-mobile-btn`), edit dialog, and landlord-only delete confirm dialog (`canDelete = role === 'landlord'`). Caretaker route `/c/notices` re-exports the landlord page.
- [`apps/web/src/pages/landlord/BuildingDetailPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/BuildingDetailPage.tsx): **Notices** tab (`activeTab === 'notices'`) filtered to that building with building-locked `NoticeComposer` modal.
- [`apps/web/src/pages/tenant/NoticesPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/NoticesPage.tsx) & [`apps/web/src/pages/tenant/HomePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx): `/t/notices` renders read-only `NoticeCard` items with cursor "Load more"; `/t` queries `useNotices({ limit: 5 })` and displays the first pinned notice (`data-testid="tenant-home-notice"`).

## 8. Where the data lives

| Data Item            | Store          | Columns / Keys                                                                                                 | Access / Permissions                                                                                    | Retention                                                       |
| -------------------- | -------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Building Notices     | Postgres       | `notices` (`id`, `org_id`, `building_id`, `title`, `body`, `pinned`, `expires_at`, `created_by`, `deleted_at`) | RLS `org_isolation`; service scopes C to `caretaker_buildings` and T to live leases; soft delete L only | Kept in DB with `deleted_at` set, hidden from all API queries   |
| Notice Outbox Event  | Postgres       | `outbox` (`org_id`, `type = 'notice.posted'`, `payload = { noticeId, buildingId, buildingName, title, body }`) | `bm_app`: `INSERT` only (`createMany`); `bm_worker`: `BYPASSRLS`                                        | Processed by `deliverOutbox`; cleaned by future retention (V15) |
| Tenant In-App Alerts | Postgres       | `notifications` (`user_id`, `org_id`, `type = 'notice.posted'`, `title`, `body`, `link = '/t/notices'`)        | RLS `own_rows` (`user_id = app.user_id`)                                                                | Until account deletion                                          |
| Socket.io Rooms      | Redis / API    | Room `building:<buildingId>` (plus `user:<userId>` for bell)                                                   | Handshake requires `bm_at` + live `sessions` row; `room:join` verified by `canJoinRoom`                 | Ephemeral (socket lifetime)                                     |
| Browser Query Cache  | TanStack Query | `keys.notices()` (`['notices', 'list', filters?]`)                                                             | In-memory; invalidated on `notice:posted` socket event or notice mutations                              | Tab session                                                     |

## 9. Data lifecycle

1. **Create**: `POST /api/notices` creates the `notices` row (`pinned` defaults to `false`, `expiresAt` defaults to `null`) and one `notice.posted` `outbox` row atomically, then emits `notice:posted` to `building:<buildingId>` (the tenants) and, since V15, to `building:<buildingId>:staff` (assigned caretakers, who never sit in the tenant room; a socket in both rooms hears it once) via `emitNoticePosted`.
2. **Update / Pin / Expiry Clear**: `PATCH /api/notices/:id` updates any subset of `title`, `body`, `pinned`, and `expiresAt` (`null` removes an expiry date). Does **not** create another `outbox` row or re-notify tenants.
3. **Expiry**: Notices with `expires_at <= clock.now()` automatically drop out of `GET /api/notices` results (no cron sweep required to hide them).
4. **Soft Delete**: `DELETE /api/notices/:id` (landlord only) sets `deleted_at = clock.now()`. Deleted notices disappear from `GET /api/notices` and return `404 NOT_FOUND` on subsequent `PATCH` or `DELETE` calls.
5. **Lease End / Account Deletion**: A tenant whose lease transitions to `ended` or `ended_with_dues` loses building visibility in `resolveVisibleBuildingIds` immediately, and (V15) `MoveOutService.endLease` removes their open sockets from `building:<id>` after the commit, so they stop receiving `notice:posted` live, and `canJoinRoom` refuses a rejoin (unless they still have a live lease in that building). If a notice author later deletes their account (V15), `notices.created_by` remains pointing to the anonymised `users` row (`Former user #…`).

## 10. Edge cases & failure modes

| Case                                                            | What happens                                                                                                                    | Where it's handled                                                      | Test proving it                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Caretaker assigned to Building A queries/posts/edits Building B | `buildingId` filter returns `[]` on `GET`; `POST`/`PATCH`/`DELETE` return `404 NOT_FOUND` without writing `notices` or `outbox` | `notices.service.ts` (`resolveVisibleBuildingIds`, `caretakerBuilding`) | `apps/api/test/notices/notices.int.test.ts` ("caretaker of another building")     |
| Assigned caretaker attempts `DELETE /api/notices/:id`           | Service confirms notice & building assignment, then throws `403 FORBIDDEN`; UI hides Delete menu item                           | `notices.service.ts` (`deleteNotice`), `NoticesPage.tsx`                | `notices.int.test.ts`, `NoticesPage.test.tsx`, `tests/e2e/notices.spec.ts`        |
| Tenant whose lease has ended                                    | `resolveVisibleBuildingIds` only includes `status IN ('active', 'notice')`, so ended tenants get `[]`                           | `notices.service.ts` (`resolveVisibleBuildingIds`)                      | `apps/api/test/notices/notices.int.test.ts` ("tenant whose only lease has ended") |
| Past `expiresAt` timestamp                                      | Rejected against `clock.now()` with `400 VALIDATION_FAILED` (`details[].path = 'expiresAt'`)                                    | `notices.service.ts` (`parseFutureExpiry`)                              | `notices.int.test.ts`, `apps/api/src/modules/notices/notices.service.test.ts`     |
| Expired or soft-deleted notice                                  | Hidden from `GET /api/notices`; `PATCH`/`DELETE` on a soft-deleted notice return `404`                                          | `notices.service.ts` (`listNotices`, `updateNotice`, `deleteNotice`)    | `apps/api/test/notices/notices.int.test.ts` ("hides expired and soft-deleted")    |
| Pinned + cursor pagination tie                                  | Orders `pinned DESC, createdAt DESC, id DESC`; keyset cursor handles pinned-to-unpinned transition; unknown cursor returns `[]` | `notices.service.ts` (`listNotices`)                                    | `notices.int.test.ts`, `notices.service.test.ts`                                  |
| Tenant in two units of same building                            | `deliverOutbox` calls `dedupeRecipients(buildingTargets)` so the tenant receives one notification/email per notice              | `deliverOutbox.ts` (`dedupeRecipients`)                                 | `apps/worker/src/jobs/deliverOutbox.ts` (`dedupeRecipients`)                      |
| Transaction rollback on post                                    | Both `notices` and `outbox` inserts roll back together; `emitNoticePosted` only runs after `$tx` resolves                       | `notices.service.ts` (`createNotice`)                                   | `apps/api/src/modules/notices/notices.service.test.ts`                            |

## 11. Security

1. **Multi-tenant RLS (`org_isolation`)**: `notices` has RLS enabled and forced in [`20261108000200_rls/migration.sql`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000200_rls/migration.sql). Cross-org requests cannot read or mutate notices (`404 NOT_FOUND` or `[]`).
2. **Building-level existence hiding**: On `DELETE /api/notices/:id`, `NoticesService.deleteNotice` checks caretaker building assignment **before** returning `403 FORBIDDEN` so an unassigned caretaker receives `404 NOT_FOUND` and cannot probe whether a notice ID exists in another building.
3. **Socket.io room authorization**: `canJoinRoom` in [`io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) verifies org membership and building/lease scope before letting any socket subscribe to `building:<buildingId>`.
4. **Validated inputs & CSRF**: All request bodies and params are validated with Zod (`packages/shared/src/api/notices.ts`), and `POST`/`PATCH`/`DELETE` require matching `Origin` + `X-CSRF-Token`.

## 12. Concepts used

- [Notification pipeline (outbox)](../concepts/notification-pipeline-outbox.md): Single `notice.posted` outbox insert inside `$tx` and worker fan-out.
- [Real-time with Socket.io](../concepts/realtime-socketio.md): Authorized `building:<id>` room joins and `notice:posted` invalidations.
- [Multi-tenancy & Postgres row-level security](../concepts/multi-tenancy-and-rls.md): `org_isolation` and `db.$tx` context enforcement.
- [Authorization](../concepts/authorization.md): Role checks + `caretaker_buildings` and live-lease scoping.
- [Validation with Zod](../concepts/validation-with-zod.md): Shared request/response schemas and strict ISO datetime validation.

## 13. Tests

- **API unit tests**: [`apps/api/src/modules/notices/notices.service.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notices/notices.service.test.ts) (visibility scoping, keyset cursor pagination, `notice.posted` outbox + `emitNoticePosted`, past `expiresAt` rejection, caretaker edit/delete rules).
- **Web unit tests**:
  - [`apps/web/src/components/domain/NoticeCard.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/NoticeCard.test.tsx) (pinned badge, landlord edit/pin/delete menu, caretaker no-delete, tenant no-menu).
  - [`apps/web/src/pages/landlord/NoticesPage.test.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/NoticesPage.test.tsx) (landlord post + delete flow, caretaker delete hidden).
- **API integration tests**: [`apps/api/test/notices/notices.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/notices/notices.int.test.ts) (all roles, building filters, expiry/soft-delete visibility, pinned-first sorting, outbox row verification, validation, landlord-only delete).
- **E2E tests**: [`tests/e2e/notices.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/notices.spec.ts) (landlord posts pinned notice -> tenant's open `/t` tab updates bell & pinned notice card live without reload -> caretaker edits without delete option -> landlord deletes).

```bash
pnpm --filter @bm/api test src/modules/notices/
pnpm --filter @bm/web test src/components/domain/NoticeCard.test.tsx src/pages/landlord/NoticesPage.test.tsx
pnpm test:int apps/api/test/notices/notices.int.test.ts
pnpm test:e2e tests/e2e/notices.spec.ts
```

## 14. Try it yourself

1. Start the dev stack (`pnpm dev`) and seed demo data (`pnpm db:seed`), which creates two notices in Rahman Properties.
2. Open an incognito window as `tenant1@demo.test` on `http://localhost:5173/t` (Rahman Villa) and keep it open.
3. In your main window, sign in as `landlord@demo.test` (or `caretaker@demo.test` for Rahman Villa), open `/l/notices` (or `/c/notices`), post a pinned notice for **Rahman Villa**, and watch the tenant's `/t` home page update live as soon as the Socket.io event arrives, followed by the bell count after `deliverOutbox` runs.
4. **Break it**: In [`apps/api/src/modules/notices/notices.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/notices/notices.service.ts), temporarily remove the `if (ctx.role === 'caretaker')` block inside `deleteNotice` and run `pnpm test:int apps/api/test/notices/notices.int.test.ts`. Observe that `"assigned caretaker -> 403 ... unassigned caretaker 404"` fails because caretakers can suddenly delete notices. Revert the change.

## 15. Self-check

<details>
<summary>1. Why does posting a notice write only one row to <code>outbox</code> instead of one row per tenant?</summary>
A building can have dozens of tenants. Writing a single <code>notice.posted</code> outbox row keeps the HTTP transaction fast and small, while the worker (<code>deliverOutbox</code>) resolves active-lease tenants asynchronously and handles per-user channel preferences and retries.
</details>

<details>
<summary>2. Why does a caretaker assigned to Building A get <code>404</code> (not <code>403</code>) when calling <code>DELETE /api/notices/:id</code> on a notice in Building B?</summary>
Checking <code>caretaker_buildings</code> before throwing <code>403</code> ensures an unassigned caretaker cannot probe UUIDs to discover whether a notice exists in another building. Only an assigned caretaker receives <code>403 FORBIDDEN</code>; an unassigned caretaker receives the same <code>404 NOT_FOUND</code> as another organisation.
</details>

<details>
<summary>3. <strong>What happens if</strong> a landlord edits a notice's title via <code>PATCH /api/notices/:id</code>—does every tenant receive another email?</summary>
No. Only <code>createNotice</code> inserts a <code>notice.posted</code> outbox row and emits <code>notice:posted</code>. Editing or pinning/unpinning an existing notice updates the <code>notices</code> table without re-notifying tenants.
</details>

<details>
<summary>4. <strong>What happens if</strong> a tenant's lease ends tomorrow—will they still see old notices for that building?</summary>
No. <code>resolveVisibleBuildingIds</code> only includes leases with <code>status IN ('active', 'notice')</code>. Once a lease status becomes <code>ended</code> or <code>ended_with_dues</code>, the tenant immediately stops seeing that building's notices.
</details>

<details>
<summary>5. How do open tenant browser tabs update immediately when a notice is posted, even before the 15-second worker tick?</summary>
Right after the database transaction commits, <code>createNotice</code> calls <code>emitNoticePosted(dto.buildingId, dto.id)</code>. Connected clients have already joined <code>building:&lt;id&gt;</code> via <code>RealtimeProvider</code>, so they receive <code>notice:posted</code> and invalidate their <code>['notices']</code> query immediately.
</details>

<details>
<summary>6. Why does <code>GET /api/notices?buildingId=&lt;foreignId&gt;</code> return <code>200 []</code> instead of <code>404</code>?</summary>
By design (documented in <code>notices.int.test.ts</code>), filtering a list by a building ID outside the caller's visible set returns an empty page (<code>{ data: [], page: { nextCursor: null } }</code>) so list filters never act as a building-ID existence oracle.
</details>
