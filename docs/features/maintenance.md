# Maintenance

> Tenant repair requests with up to 3 private photos, a role-enforced 5-state workflow, append-only timeline events, live Socket.io updates across browser tabs, a 7-day tenant reopen window, and a daily `01:00` Asia/Dhaka auto-close worker job. Written in task V12 (stories M1 to M4) from the code on this branch and its tests. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

BasaManager replaces ad-hoc phone calls and WhatsApp repair messages with a structured, auditable maintenance workflow shared across tenants, caretakers, and landlords:

1. **Tenant requests & private photos**: A tenant on an active or notice lease submits a request ([`RequestNewPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/RequestNewPage.tsx)) choosing one of 7 categories (`plumbing`, `electrical`, `gas`, `lift`, `cleaning`, `security`, `other`), a priority (`low`, `normal`, `urgent`), a title, a description, and up to 3 `maintenance_photo` images uploaded via [`PhotoPicker.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/PhotoPicker.tsx) (`POST /api/files`).
2. **Staff board, assignment & step-by-step state machine**: Landlords and building-assigned caretakers triage requests on [`MaintenancePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/MaintenancePage.tsx) (5-column Kanban board on desktop, status-chip list on mobile) and [`TodayPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/caretaker/TodayPage.tsx) (caretaker's assigned queue ordered by priority then age). Pure rules in [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts) restrict every transition by actor and current status.
3. **Live timeline & notifications**: Every status move, assignment, photo, and comment appends an immutable row to `maintenance_events` and queues a `maintenance.created` or `maintenance.updated` outbox alert. After the transaction commits, the API emits `maintenance:updated` over Socket.io to `request:<id>` and `building:<id>` rooms so open screens refetch and highlight changes without reloading.
4. **7-day reopen & daily auto-close**: Once staff mark a request `resolved`, the tenant has strictly less than 7 days (`now < resolvedAt + 7 days`) to reopen it or confirm it `closed` on [`RequestDetailPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/RequestDetailPage.tsx). Every day at `01:00` Asia/Dhaka time, [`autoCloseRequests.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.ts) closes any `resolved` request whose `resolvedAt` is 7 or more days old.

Stories from `.agent/01-PRODUCT.md`:

- **M1**: Tenant raises a request with category, description, priority, and up to 3 photos.
- **M2**: Staff assign, comment, and step a request through `open → assigned → in_progress → resolved → closed`; tenant can reopen within 7 days of resolve, and requests auto-close after 7 days.
- **M3**: Tenant and staff see status changes and comments live without refreshing via Socket.io.
- **M4**: Landlord and caretakers see open requests filtered by building, priority, and assignee, with request age indicators.

![Landlord Maintenance Kanban Board (Desktop 1440x900 Light)](/screenshots/maintenance/board-1440-light.png)

![Tenant New Maintenance Request Form (Desktop 1440x900 Light)](/screenshots/maintenance/request-new-1440-light.png)

## 2. Explain it in 2 minutes

> "When a tenant's kitchen sink leaks, they open BasaManager on their phone, pick 'Plumbing', set the priority, snap up to three photos, and tap 'Send request'. First, the browser uploads each photo to `/api/files`, where we check the file's actual magic bytes, strip EXIF location data with Sharp, and save both a 2000 px original and a 400 px thumbnail in private storage—no public image URLs ever exist.
>
> Next, `POST /api/maintenance` locks those photo rows `FOR UPDATE`, proves the tenant uploaded them and hasn't attached them to another request, and inserts the request, a `created` event, one `photo` event per image, and a `maintenance.created` outbox message—all in one Postgres transaction.
>
> On the landlord's Kanban board and the caretaker's mobile list, requests are grouped into five columns: `open`, `assigned`, `in_progress`, `resolved`, and `closed`. Every move goes through our pure state machine in `packages/domain`. Before any status change or assignment, the API locks the request row with `SELECT ... FOR UPDATE` so two people clicking at the same millisecond can never corrupt the timeline: the winner commits and the loser gets `409 INVALID_TRANSITION`.
>
> A tenant's open request page joins the Socket.io room `request:<id>` (verified against Postgres memberships); landlords and caretakers are put into staff-only rooms by the server when they connect. As soon as the transaction commits, the API broadcasts `maintenance:updated` to the request room and those staff rooms (never to the shared building room other tenants are in), so the tenant's screen flips from 'Assigned' to 'In progress' to 'Resolved' without hitting refresh. Once resolved, the tenant sees a banner giving them 7 days to either confirm and close it or reopen it if the leak came back. If they do nothing for 7 days, our `01:00` Dhaka worker job automatically closes it and sends the same live event, so an open page drops its Close/Reopen buttons."

## 3. Level 0 diagram

![Maintenance, level 0](../diagrams/maintenance/l0-maintenance.svg)

Data in: Tenant repair details + `maintenance_photo` uploads, staff assignments/transitions/comments, and the `01:00` Asia/Dhaka `autoCloseRequests` cron tick.  
Data out: Request and timeline DTOs (`allowedActions`, `canReopenUntil`), 5-minute signed photo URLs, live `maintenance:updated` Socket.io frames, and `maintenance.created` / `maintenance.updated` outbox notifications.  
Postgres stores `maintenance_requests`, `maintenance_events`, `files`, and `outbox` under strict Row-Level Security (`org_isolation`); Redis carries Socket.io pub/sub frames and the `lock:job:autoCloseRequests` job mutex.

## 4. Level 1 diagram

![Maintenance, level 1: Subsystems & Dataflow](../diagrams/maintenance/l1-maintenance.svg)

Requests flow through five coordinated subsystems:

1. **Guards & Photo Upload**: Every maintenance route passes CSRF verification, Redis rate limiting, `requireUser`, `requireMembership` (`X-Org-Id`), role checks, and shared Zod schemas. Photos upload first via `POST /api/files` (`FilesService.uploadFile`), which validates ≤ 5 MB payloads, sniffs magic bytes, re-encodes via `sharp`, and writes private objects.
2. **MaintenanceService & Domain Rules**: `MaintenanceService` enforces tenant lease ownership, caretaker building scoping (`caretaker_buildings`), deterministic `files` row locking (`validatePhotoFiles`), `FOR UPDATE` request row locking (`lockAndFetchRequest`), and the pure state machine in `packages/domain/src/maintenance/index.ts`.
3. **Real-Time Broadcast**: After commit, `emitMaintenanceUpdated` emits `maintenance:updated` to `request:<id>`, `org:<orgId>:landlord` and `building:<buildingId>:staff` (staff rooms are joined by the server on connect; the shared `building:<id>` room is for notices only, because every tenant of the building is in it). `autoCloseRequests` emits the same event to the same rooms through the worker's Redis emitter after it closes a request. Browser tabs subscribed via `useRealtimeRoom` / `useRealtimeRooms` invalidate TanStack Query caches and highlight the changed card or timeline row for 2.5 seconds.
4. **Outbox Notifications**: Every creation, assignment, status change, and comment writes `maintenance.created` or `maintenance.updated` into `outbox` inside the same `$tx` so `deliverOutbox` delivers in-app bell alerts, React Emails, and Web Push asynchronously.
5. **Daily Auto-Close Cron**: At `01:00` Asia/Dhaka, `autoCloseRequestsJob` acquires `lock:job:autoCloseRequests` in Redis and closes any `resolved` request in an active org where `now >= resolvedAt + 7 days`.

![Staff Maintenance Detail Drawer (Desktop 1440x900 Light)](/screenshots/maintenance/drawer-1440-light.png)

![Tenant Maintenance Detail & Resolved Action Banner (Desktop 1440x900 Light)](/screenshots/maintenance/request-detail-1440-light.png)

## 5. Level 2 diagram

### 5.1 Status-change execution path

![Status Change Path, level 2: Lock, Transition, Outbox & Socket Emit](../diagrams/maintenance/l2-status-change.svg)

Inside `MaintenanceService.changeStatus()` and `assignRequest()` ([`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts)):

1. **Lock & Scope (`lockAndFetchRequest`)**: Performs a plain read of `{ id, buildingId, leaseId }` and runs `assertRequestVisible` (landlord = whole org, caretaker = assigned `caretaker_buildings`, tenant = `lease_tenants` on `req.leaseId`) **before** locking; any miss or scope denial throws `404 NOT_FOUND` without taking a row lock. Once visible, executes `SELECT id FROM maintenance_requests WHERE org_id = ... AND id = ... FOR UPDATE` and hydrates the row.
2. **Domain Check**: Evaluates `domainTransition(req.status, input.to, { actor, now: clock.now(), resolvedAt: req.resolvedAt })` (or `domainAssign` + building-caretaker membership lookup for `/assign`). Invalid transitions throw `409 INVALID_TRANSITION` and roll back the transaction cleanly.
3. **Update + Append Event**: Updates `maintenance_requests` (`resolvedAt = now` on `resolved`, `closedAt = now` on `closed`, `resolvedAt = null` + `assignedTo = null` + `reopenCount + 1` on `open`) and appends an immutable `maintenance_events` row (`kind: 'status'` or `'assigned'`).
4. **Queue Outbox**: Resolves target recipients (`resolveOutboxRecipients`: staff actions notify active lease tenants; tenant actions notify the org's active landlord + active assignee) and writes `maintenance.updated` via `tx.outboxMessage.createMany(...)`.
5. **Commit & Emit**: Only after `$tx` commits does the API call `emitMaintenanceUpdated({ requestId, buildingId, status, eventId })`, preventing phantom WebSocket updates on rolled-back transactions.

### 5.2 Status state machine (`stateDiagram-v2`)

Every allowed state transition, assignment rule, reopen boundary, and auto-close move implemented in [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts):

```mermaid
stateDiagram-v2
  [*] --> open : Tenant creates (POST /api/maintenance)

  open --> assigned : Landlord or Caretaker via POST /assign
  assigned --> assigned : Landlord or Caretaker reassigns via /assign
  assigned --> in_progress : Landlord or Caretaker (start)

  in_progress --> in_progress : Landlord or Caretaker reassigns via /assign
  in_progress --> resolved : Landlord or Caretaker (resolve, stamps resolvedAt)

  resolved --> closed : Landlord, Caretaker, or Tenant (close, stamps closedAt)
  resolved --> closed : Worker autoCloseRequests (7+ days after resolvedAt)
  resolved --> open : Tenant reopens (within 7d of resolvedAt, clears resolvedAt & assignedTo, reopenCount++)

  closed --> [*] : Terminal (no transitions, no comments)
```

Key invariants from [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts):

- `open → assigned` happens **only** via `POST /api/maintenance/:id/assign` (`domainAssign`). `maintenanceTargetStatusSchema` excludes `'assigned'`, so `POST /api/maintenance/:id/status` with `{ to: 'assigned' }` fails Zod validation (`400 VALIDATION_FAILED`).
- Staff (`landlord`, `caretaker`) move strictly one step forward (`assigned → in_progress → resolved → closed`) and can never jump directly from `open` to `in_progress`, skip steps, or reopen a `resolved` request.
- Tenants can move `resolved → closed` at any time (even after 7 days), and can reopen `resolved → open` strictly while `now < resolvedAt + 7 days` (`REOPEN_WINDOW_DAYS = 7`). At `>= 7 days`, reopen returns `409 INVALID_TRANSITION`.
- `closed` is terminal: `allowedActions('closed', ...)` returns `[]`, and `addComment` rejects closed requests with `409 INVALID_TRANSITION` for every role.

## 6. Sequence diagrams

### 6.1 Tenant creates a request with photos

```mermaid
sequenceDiagram
  autonumber
  participant T as Tenant Browser (RequestNewPage)
  participant API as Express API (Files & Maintenance)
  participant ST as Private Storage (Local / Cloudinary)
  participant DB as PostgreSQL (RLS)
  participant IO as Socket.io (Redis Adapter)

  loop Up to 3 images via PhotoPicker
    T->>API: POST /api/files (multipart file, kind='maintenance_photo')
    API->>API: detectMime() sniff + Sharp EXIF strip + 400px thumb
    API->>ST: storage.save() (authenticated / local)
    API->>DB: INSERT INTO files (kind='maintenance_photo', uploaded_by=tenant)
    API-->>T: 201 { fileId }
  end

  T->>API: POST /api/maintenance { leaseId, category, priority, title, description, photoFileIds }
  API->>DB: BEGIN $tx (orgId, userId, role='tenant')
  API->>DB: Verify active/notice lease_tenants membership
  API->>DB: SELECT id FROM files ... FOR UPDATE (sorted IDs, verify owner/kind/unattached)
  API->>DB: INSERT INTO maintenance_requests (status='open')
  API->>DB: INSERT INTO maintenance_events (kind='created' + 1 'photo' per fileId)
  API->>DB: tx.outboxMessage.createMany({ type: 'maintenance.created' })
  API->>DB: COMMIT $tx
  API->>IO: emitMaintenanceUpdated({ requestId, buildingId, status: 'open', eventId })
  API-->>T: 201 { data: MaintenanceRequest }
```

### 6.2 Staff changes status and tenant's open page updates live

```mermaid
sequenceDiagram
  autonumber
  participant T as Tenant Browser (RequestDetailPage)
  participant IO as Socket.io Server (Redis Adapter)
  participant API as Express API (MaintenanceService)
  participant DB as PostgreSQL (RLS)
  participant C as Caretaker / Landlord Browser

  T->>IO: Socket connect (bm_at cookie) -> room:join { type: 'request', id }
  IO->>DB: canJoinRoom() verifies tenant lease_tenants row
  IO-->>T: joined room request:<id>

  C->>API: POST /api/maintenance/:id/status { to: 'in_progress', note }
  API->>DB: BEGIN $tx -> plain read + assertRequestVisible() -> SELECT ... FOR UPDATE
  API->>API: domainTransition('assigned', 'in_progress')
  API->>DB: UPDATE maintenance_requests SET status='in_progress'
  API->>DB: INSERT INTO maintenance_events (kind='status', from='assigned', to='in_progress')
  API->>DB: tx.outboxMessage.createMany({ type: 'maintenance.updated', recipientUserIds })
  API->>DB: COMMIT $tx
  API->>IO: emitMaintenanceUpdated() -> .to('request:'+id).to('building:'+buildingId)
  API-->>C: 200 { data: MaintenanceRequest }

  IO-->>T: maintenance:updated { requestId, status: 'in_progress', eventId }
  T->>T: RealtimeProvider invalidates ['maintenance'] & keys.maintenanceRequest(id)
  T->>API: GET /api/maintenance/:id
  API-->>T: 200 { data: MaintenanceDetail } -> badge updates & new event highlights 2.5s
```

### 6.3 Failure path: invalid transition -> 409 INVALID_TRANSITION

```mermaid
sequenceDiagram
  autonumber
  participant C as Caretaker / Tenant Client
  participant G as Guards (CSRF, requireUser, requireMembership, Zod)
  participant S as MaintenanceService.changeStatus
  participant D as domain.transition()
  participant DB as PostgreSQL (RLS)

  C->>G: POST /api/maintenance/:id/status { to: 'in_progress' } (already resolved)
  G->>S: changeStatus(ctx, id, { to: 'in_progress' })
  S->>DB: BEGIN $tx
  S->>DB: lockAndFetchRequest() -> SELECT ... FOR UPDATE (status='resolved')
  S->>S: assertRequestVisible() passes
  S->>D: domainTransition('resolved', 'in_progress', ctx)
  D-->>S: { ok: false, code: 'INVALID_TRANSITION' }
  S->>DB: ROLLBACK $tx (no status update, no event, no outbox row)
  S-->>C: 409 { error: { code: 'INVALID_TRANSITION', message: 'Cannot transition...' } }
  Note over S,C: emitMaintenanceUpdated() is never called
```

## 7. Code walk

### Domain state machine & shared contracts

- [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts): Pure state machine (`REOPEN_WINDOW_DAYS = 7`, `AUTO_CLOSE_DAYS = 7`, `reopenDeadline`, `transition`, `assign`, `allowedActions`, `shouldAutoClose`). Takes `now: Date` explicitly; never reads `Date.now()`.
- [`packages/shared/src/enums.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/enums.ts): Shared Zod enums `maintenanceCategorySchema`, `maintenancePrioritySchema`, `maintenanceStatusSchema`, and `maintenanceEventKindSchema` mirrored to Prisma enums.
- [`packages/shared/src/api/maintenance.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/maintenance.ts): Request and response schemas (`createMaintenanceRequestSchema`, `listMaintenanceQuerySchema` with `status`, `active`, `buildingId`, `priority`, `assignedToMe`, `assignMaintenanceSchema`, `maintenanceTargetStatusSchema`, `maintenanceStatusChangeSchema`, `maintenanceCommentSchema`, `maintenanceRequestResponseSchema`, `maintenanceDetailResponseSchema`, `maintenanceEventResponseSchema`).

### Express API, files & Socket.io

- [`apps/api/src/app.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts): Mounts `createMaintenanceRoutes` at `/api/maintenance` and `createFilesRoutes` at `/api/files` behind `requestId`, `helmet`, `cookieParser`, and `createCsrfMiddleware`.
- [`apps/api/src/modules/maintenance/maintenance.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.routes.ts): Applies `rateLimiters.generalLimiter`, `createRequireUser`, and `createRequireMembership`, then wires `POST /` (`requireRole('tenant')`), `GET /`, `GET /:id`, `POST /:id/assign` (`requireRole('landlord', 'caretaker')`), `POST /:id/status`, and `POST /:id/comments` with Zod `validate(...)`.
- [`apps/api/src/modules/maintenance/maintenance.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.controller.ts): Extracts `req.org` and `req.user` into `MaintenanceContext` and delegates HTTP handlers to `MaintenanceService`.
- [`apps/api/src/modules/maintenance/maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts):
  - `validatePhotoFiles`: Sorts UUIDs, locks `files` rows `FOR UPDATE`, enforces `kind = 'maintenance_photo'`, `uploadedBy = ctx.userId`, `deletedAt = null`, and ensures no `maintenance_events` row already references the file.
  - `assertRequestVisible` & `lockAndFetchRequest`: Plain read + visibility check (`404 NOT_FOUND` for tenants outside `lease_tenants` and caretakers outside `caretaker_buildings`) before locking the request row `FOR UPDATE`.
  - `createRequest`: Verifies active/notice lease membership, creates `maintenance_requests` (`open`), appends `created` and `photo` events, inserts `maintenance.created` into `outbox`, and emits `maintenance:updated` post-commit.
  - `listRequests`: Filters by visibility and `status` / `active` (`active=true` matches `open`, `assigned`, `in_progress`, `resolved`; `status` wins if both are passed) / `buildingId` / `priority` / `assignedToMe` and picks one of three orders: `status=closed` → `closedAt desc, id desc` (most recently closed first); tenant callers → `createdAt desc, id desc` (newest first); staff otherwise → `priority desc, createdAt asc, id asc` (the working queue). It paginates deterministically with an id cursor whose `buildCursorWhere(order, cursorRow)` follows the same order and breaks ties on `id`.
  - `getRequest`: Fetches chronological `events` and computes caller-specific `allowedActions` via `allowedActions(...)`.
  - `assignRequest`: Verifies target is an active `caretaker` assigned to `req.buildingId`, runs `domainAssign`, updates `status` + `assignedTo`, appends `assigned` event, queues `maintenance.updated`, and emits `maintenance:updated`.
  - `changeStatus`: Runs `domainTransition`, updates timestamps/counters (`resolvedAt`, `closedAt`, and on reopen `resolvedAt = null`, `assignedTo = null`, `reopenCount + 1`), appends `status` event, queues `maintenance.updated` to the opposite party (`resolveOutboxRecipients`), and emits `maintenance:updated`.
  - `addComment`: Blocks `closed` requests (`409 INVALID_TRANSITION`), validates optional `fileId`, appends `comment` event, touches `updatedAt`, queues `maintenance.updated`, and emits `maintenance:updated`.
- [`apps/api/src/modules/files/files.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.ts): Handles `maintenance_photo` uploads (`detectMime`, `processImage` 2000 px + 400 px thumbnail) and enforces building/lease scoping in `getFileSignedUrl` before issuing 300-second signed URLs.
- [`apps/api/src/realtime/io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) & [`apps/api/src/realtime/emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts): `canJoinRoom` authorizes `request:<id>` and `building:<id>` subscriptions in `db.$tx`; `emitMaintenanceUpdated` broadcasts `maintenance:updated` to both rooms.

### Background worker & email templates

- [`apps/worker/src/jobs/autoCloseRequests.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.ts) & [`apps/worker/src/jobs/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/index.ts): Registers `autoCloseRequestsJob` (`0 1 * * *` Asia/Dhaka, 120s Redis lock `lock:job:autoCloseRequests`). Queries `resolved` candidates older than 7 days in active orgs, locks each row `FOR UPDATE`, re-checks `shouldAutoClose`, sets `closed` + `closedAt`, appends a `status` event (`'Closed automatically after 7 days'`), queues `maintenance.updated` to active lease tenants, and records a `job_runs` row (`status: failed > 0 ? 'failed' : 'ok'`, `details.failed`).
- [`apps/worker/src/jobs/deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts) & [`apps/worker/src/emails/render.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/emails/render.ts): Resolves `maintenance.created` (landlord + building caretakers) and `maintenance.updated` recipients, setting per-recipient staff links by active membership role (`/c/maintenance?request=<id>` for caretakers, `/l/maintenance?request=<id>` for landlords, `/t/requests/<id>` for tenants) across both `resolveStaffForBuilding` and `recipientUserIds` paths, and renders React Email templates.

### Frontend PWA

- [`apps/web/src/lib/api/maintenance.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/maintenance.ts) & [`apps/web/src/lib/api/keys.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/keys.ts): TanStack Query hooks (`useMaintenanceRequests`, `useMaintenanceRequest` with list-cache `placeholderData`, `useCreateMaintenanceRequest`, `useAssignMaintenance`, `useTransitionMaintenanceStatus`, optimistic `useAddMaintenanceComment`, `useFileSignedUrl`, `useLandlordCaretakers`).
- [`apps/web/src/app/RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx) & [`apps/web/src/lib/socket.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/socket.ts): Manages reference-counted `room:join` / `room:leave` via `useRealtimeRoom` and `useRealtimeRooms`, invalidates `['maintenance']` and `keys.maintenanceRequest(id)` on `maintenance:updated`, and drives the 2.5s `useLastMaintenanceUpdate()` highlight.
- [`apps/web/src/pages/landlord/MaintenancePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/MaintenancePage.tsx), [`MaintenanceBoard.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/MaintenanceBoard.tsx), & [`RequestCard.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/RequestCard.tsx): Shared landlord/caretaker view (`/l/maintenance`, `/c/maintenance`) with desktop Kanban board (closed column collapsed past 5 items), mobile status chips, URL-synced `?requestId=` detail drawer, status buttons rendered strictly from `allowedActions`, and photo thumbnail viewer.
- [`apps/web/src/pages/caretaker/TodayPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/caretaker/TodayPage.tsx) & [`apps/web/src/pages/landlord/LeaseDetailPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/LeaseDetailPage.tsx): Caretaker Today screen lists `assignedToMe: true` non-closed requests sorted by priority then age; landlord lease detail has a **Requests** tab filtered to that lease.
- [`apps/web/src/pages/tenant/RequestsPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/RequestsPage.tsx), [`RequestNewPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/RequestNewPage.tsx), [`RequestDetailPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/RequestDetailPage.tsx), & [`HomePage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/tenant/HomePage.tsx): Tenant list with filter chips (`all`, `active`, `resolved`, `closed`), new request form with [`PhotoPicker.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/PhotoPicker.tsx), live detail view with resolved close/reopen banner (`data-testid="resolved-action-banner"`), and open-requests summary on tenant Home.
- [`apps/api/prisma/seed-repo.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/seed-repo.ts): `seedMaintenanceRequests` seeds 5 demo requests across all 5 statuses (`open`, `assigned`, `in_progress`, `resolved`, `closed`) through `MaintenanceService`.

## 8. Where the data lives

| Data Item                    | Store                   | Columns / Keys                                                                                                                                                                                                   | Access / Permissions                                                                                                                                                                    | Retention                                    |
| ---------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Repair requests              | Postgres                | `maintenance_requests` (`id`, `org_id`, `building_id`, `unit_id`, `lease_id`, `created_by`, `category`, `priority`, `title`, `description`, `status`, `assigned_to`, `resolved_at`, `closed_at`, `reopen_count`) | RLS `org_isolation` (`org_id = app.org_id`). Service narrows to own lease (tenant), assigned buildings (caretaker), or org (landlord).                                                  | Forever (no delete route)                    |
| Timeline events              | Postgres                | `maintenance_events` (`id`, `org_id`, `request_id`, `actor_id`, `kind`, `from_status`, `to_status`, `body`, `file_id`, `created_at`)                                                                             | RLS `org_isolation`. `REVOKE DELETE` from `bm_app` and `bm_worker` in `20261108000300_constraints_grants_views`.                                                                        | Forever; immutable **history**               |
| Maintenance photos           | Postgres + Object Store | `files` (`kind = 'maintenance_photo'`, `public_id`, `resource_type = 'image'`, `uploaded_by`, `deleted_at`) + `basamanager/<env>/org/<orgId>/maintenance_photo/<fileId>`                                         | RLS `org_isolation` (`no_caretaker_documents` allows `maintenance_photo` for caretakers). `FilesService.getFileSignedUrl` checks building/lease scope before issuing 5-min signed URLs. | Kept with request history                    |
| Outbox alerts                | Postgres                | `outbox` (`type` = `'maintenance.created'` \| `'maintenance.updated'`, `payload`, `status`)                                                                                                                      | `bm_app`: `INSERT` only (`createMany`). `bm_worker`: full `BYPASSRLS`.                                                                                                                  | Cleaned by retention job after delivery      |
| Job run & lock               | Postgres + Redis        | Postgres `job_runs` (`job = 'autoCloseRequests'`); Redis `lock:job:autoCloseRequests` (120s TTL)                                                                                                                 | Worker `bm_worker`; `job_runs` exposed via `admin_health` view.                                                                                                                         | Ephemeral lock; retention job for `job_runs` |
| Live room membership & cache | Redis + Browser         | Socket.io rooms `request:<id>`, `org:<id>:landlord`, `building:<id>:staff`; TanStack Query `keys.maintenanceRequests()`, `keys.maintenanceRequest(id)`                                                           | Server validates `canJoinRoom` in `db.$tx` on `room:join`.                                                                                                                              | Transient per connection / session           |

## 9. Data lifecycle

1. **Create**: Tenant uploads up to 3 images (`kind = 'maintenance_photo'`) to `/api/files`, then posts `photoFileIds` to `POST /api/maintenance`. `MaintenanceService.createRequest` locks the `files` rows, inserts the `open` request, appends `created` and `photo` events, and inserts `maintenance.created` into `outbox`.
2. **Assign & Reassign**: Staff assigns an active caretaker of that building (`POST /api/maintenance/:id/assign`), moving `open → assigned` (or preserving `assigned` / `in_progress` on reassignment) and appending an `assigned` event.
3. **Progress, Resolve, Reopen & Auto-Close**: Staff advance `assigned → in_progress → resolved` (stamping `resolvedAt`) and `resolved → closed` (stamping `closedAt`). Within `< 7 days` of `resolvedAt`, the tenant may reopen (`resolved → open`, clearing `resolvedAt` and `assignedTo` and incrementing `reopenCount`) or close (`resolved → closed`). At `>= 7 days`, `autoCloseRequests` closes the request and records `Closed automatically after 7 days`.
4. **Comment**: Any non-closed request accepts comments (`POST /api/maintenance/:id/comments`) with optional single `fileId` attachment, touching `updatedAt` without changing `status`.
5. **No Delete**: There is no `DELETE /api/maintenance/:id` route, `maintenance_requests` rows are kept permanently, and `bm_app`/`bm_worker` have no `DELETE` privilege on `maintenance_events`.
6. **Lease End & Account Deletion**: Per `.agent/03-DATABASE.md`, when a lease ends or a tenant/caretaker is removed from an org, maintenance requests, timeline events, and `maintenance_photo` attachments stay intact for the landlord's property history (ended-lease tenants lose `building:<id>` room access: `canJoinRoom` refuses a rejoin and `leaveBuildingRooms` in `realtime/emit.ts` removes their open sockets from the building and request rooms, to be called by the V15 move-out flow; caretakers who are unassigned leave those rooms immediately, while existing `lease_tenants` links preserve read-only history). When a user deletes their account (A8, V15), `users` is anonymised to `Former user #<short id>` while `maintenance_requests`, `maintenance_events`, and attached photos remain intact for the landlord.

## 10. Edge cases & failure modes

| Case                                                                   | What happens                                                                                                                                                                                                                                                               | Where it's handled                                                                                                                                                                                                                                                                                                                                                             | Test proving it                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrent status changes on same request                              | `SELECT ... FOR UPDATE` serializes the two transactions; first commits `200`, second re-reads updated status and fails with `409 INVALID_TRANSITION`, leaving 1 event and 1 outbox row                                                                                     | `lockAndFetchRequest` + `domainTransition` in [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts)                                                                                                                                                                                            | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`two concurrent moves of the same request: exactly one wins, the other is 409`)                                                                                                                                                                                        |
| Reopen boundary (`< 7d` vs `=== 7d` vs `> 7d`)                         | Tenant reopen succeeds at `6d 23h 59m`, fails with `409 INVALID_TRANSITION` at `>= 7d` (`now < resolvedAt + 7d` is false); tenant `closed` still succeeds                                                                                                                  | `isWithinReopenWindow` in [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts)                                                                                                                                                                                                             | [`maintenance.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/maintenance.test.ts) (`transition — tenant reopen window boundaries`) & [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts)                                                                                       |
| Auto-close idempotency, lock & suspended orgs                          | `runAutoCloseRequests` locks each candidate `FOR UPDATE`, re-checks `shouldAutoClose` (`>= 7d` and `status === 'resolved'`), skips suspended orgs and already-closed rows; `withJobLock` skips overlapping runs                                                            | [`autoCloseRequests.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.ts) & [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts)                                                                                                               | [`autoCloseRequests.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.test.ts) (`skips suspended orgs and requests not yet past 7 days...`, `skips execution when Redis job lock is already held`) & [`maintenance.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/maintenance.test.ts) (`shouldAutoClose`) |
| Caretaker of another building                                          | List omits other buildings; detail, assign, status, comment, and `/api/files/:id/url` return `404 NOT_FOUND`; Socket.io `room:join` replies `Forbidden`                                                                                                                    | `assertRequestVisible` in [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts), [`files.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.ts), [`io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`not visible is 404 NOT_FOUND`, `a caretaker of another building gets 404`)                                                                                                                                                                                            |
| Cross-org access                                                       | Org B landlord/caretaker get `404 NOT_FOUND` on every route; Org B tenant gets `404` creating on Org A lease; Org B photo rejected (`400 VALIDATION_FAILED`)                                                                                                               | Postgres RLS `org_isolation` (`20261108000200_rls`) + composite `(org_id, id)` FKs + `orgId` filters                                                                                                                                                                                                                                                                           | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`org B staff cannot see or act on an org A request...`, `a tenant of org B cannot raise a request on an org A lease...`)                                                                                                                                               |
| Photo of another user / wrong kind / already attached / >3             | `validatePhotoFiles` locks `files` rows `FOR UPDATE` in sorted order, rejects foreign `uploadedBy`, wrong `kind`, duplicate/attached `fileId`, and rolls back the whole request atomically                                                                                 | `validatePhotoFiles` in [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts) & [`createMaintenanceRequestSchema`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/maintenance.ts)                                                                                   | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`is atomic: a bad photo leaves no request...`, `a photo uploaded by another user is rejected`, `a photo already attached...`)                                                                                                                                          |
| Disallowed transition or comment on closed request                     | UI hides invalid buttons via `allowedActions`; direct API calls return `409 INVALID_TRANSITION` without changing DB or emitting events                                                                                                                                     | [`packages/domain/src/maintenance/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/index.ts) & [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts)                                                                                               | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`5x5x3` invalid matrix, `closed requests accept no comments`), [`maintenance.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/maintenance.spec.ts)                                                                                                |
| Assigning non-building or removed caretaker                            | Rejects tenant, landlord, removed caretaker, or caretaker of another building (`400 VALIDATION_FAILED`)                                                                                                                                                                    | `assignRequest` (`caretakerBuildings: { some: { orgId, buildingId } }`) in [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts)                                                                                                                                                               | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`only caretakers of that building...`, `a removed caretaker membership cannot be assigned`)                                                                                                                                                                            |
| Attempted `DELETE` on request or history                               | No `DELETE` endpoint (`404`); Postgres revokes `DELETE` on `maintenance_events` (`42501`)                                                                                                                                                                                  | [`maintenance.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.routes.ts) & `20261108000300_constraints_grants_views`                                                                                                                                                                                                | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) & [`role-grants.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/role-grants.int.test.ts)                                                                                                                                                  |
| Cursor pagination tie & cross-tenant cursor                            | Staff queue `priority desc, createdAt asc, id asc`, tenants `createdAt desc, id desc`, `status=closed` `closedAt desc, id desc`; `buildCursorWhere` follows the same order and breaks ties on `id`; foreign cursor yields empty list                                       | `buildCursorWhere` in [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts)                                                                                                                                                                                                                    | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`cursor pagination walks every item...`, `a cursor never leaks another tenant requests`)                                                                                                                                                                               |
| Tenant in a building room (for notices) hears another tenant's request | It cannot: `maintenance:updated` goes only to `request:<id>`, `org:<id>:landlord` and `building:<id>:staff`; the staff rooms are server-joined and `room:join` accepts only `building`/`request`. `RealtimeProvider`'s tenant filter stays as defence in depth (issue #36) | `emitMaintenanceUpdated` in [`emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts), `joinStaffRooms` in [`io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts)                                                                                                                                         | [`realtime.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/auth/realtime.int.test.ts) (`a tenant in building:<id> does not receive another tenant maintenance:updated...`), [`emit.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.test.ts)                                                                                         |
| Caretaker unassigned while a request drawer is open                    | `updateCaretakerBuildings` looks up the requests of every building the caretaker lost and `updateCaretakerBuildingRooms` makes their sockets leave `building:<id>`, `building:<id>:staff` and those `request:<id>` rooms; a rejoin is `Forbidden` (issue #40)              | `updateCaretakerBuildings` in [`orgs.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/orgs/orgs.service.ts), [`emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts)                                                                                                                                   | [`realtime.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/auth/realtime.int.test.ts) (`#40: unassigning a caretaker...`), [`orgs.service.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/orgs/orgs.service.test.ts)                                                                                                                      |
| Auto-close while the request page is open                              | The job emits `maintenance:updated` (`status: 'closed'`) after commit to the same rooms as the API, so the page refetches and the Close/Reopen buttons disappear; a Redis failure is logged and never fails the job (issue #41)                                            | [`autoCloseRequests.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.ts), [`socketEmitter.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/lib/socketEmitter.ts)                                                                                                                                            | [`autoCloseRequests.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.test.ts) (`#41: emits maintenance:updated...`, `#41: a failing emitter never fails the job`)                                                                                                                                                                                      |
| Long history: 60 closed requests and one open one                      | `active=true` returns the open one on page 1; `status=closed` returns the most recently closed first; a tenant's unfiltered list starts with their newest request (issue #38)                                                                                              | `ORDER_BY` / `buildCursorWhere` in [`maintenance.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/maintenance/maintenance.service.ts)                                                                                                                                                                                                       | [`maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) (`#38: 60 closed + 1 open...`, `#38: the closed and tenant orders keep a stable cursor...`)                                                                                                                                                                             |

## 11. Security

1. **Dual Multi-Tenant & Role Isolation**: Postgres RLS (`org_isolation` in [`20261108000200_rls/migration.sql`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000200_rls/migration.sql)) and composite `(org_id, id)` foreign keys isolate every organisation's requests, events, and files, while `assertRequestVisible` narrows caretakers to assigned buildings and tenants to their own leases—always returning `404 NOT_FOUND` instead of `403` to prevent cross-tenant existence probing.
2. **Route & Actor Enforcement**: `POST /api/maintenance` requires `tenant` (`requireRole('tenant')`); `POST /api/maintenance/:id/assign` requires `landlord` or `caretaker`; `domainTransition` enforces per-actor allowed moves.
3. **Immutable History**: `bm_app` and `bm_worker` have `REVOKE DELETE ON maintenance_events` in [`20261108000300_constraints_grants_views/migration.sql`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/prisma/migrations/20261108000300_constraints_grants_views/migration.sql), and no API route deletes `maintenance_requests`.
4. **Private Photos & Upload Validation**: [`FilesService`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/files/files.service.ts) enforces a 5 MB cap, sniffs magic bytes (`415 UNSUPPORTED_MEDIA_TYPE` on executables/spoofed files), strips EXIF metadata with `sharp`, stores objects privately, verifies building/lease scope in `getFileSignedUrl`, and issues 300-second HMAC/Cloudinary signed URLs. `validatePhotoFiles` locks `files` rows `FOR UPDATE` so a tenant cannot attach someone else's `fileId` or reuse an already-attached file.
5. **Authorized Socket.io Rooms**: `attachRealtime` in [`io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts) authenticates the `httpOnly` `bm_at` cookie and active session row, and `canJoinRoom` validates `request:<id>` and `building:<id>` access inside `db.$tx` on every `room:join`.

## 12. Concepts used

- [Transactions & locking](../concepts/transactions-and-locking.md): `SELECT ... FOR UPDATE` on `maintenance_requests` and sorted `files` rows to serialize concurrent mutations.
- [Real-time with Socket.io](../concepts/realtime-socketio.md): `request:<id>` and `building:<id>` rooms, `canJoinRoom` authorization, and post-commit `emitMaintenanceUpdated`.
- [Background jobs & cron](../concepts/background-jobs.md): `autoCloseRequestsJob` at `01:00` Asia/Dhaka with `withJobLock` (`lock:job:autoCloseRequests`).
- [File uploads & signed URLs](../concepts/file-uploads-and-signed-urls.md): Magic-byte sniffing, EXIF stripping, thumbnails, and 5-minute signed URLs for `maintenance_photo`.
- [Notification pipeline (outbox)](../concepts/notification-pipeline-outbox.md): Atomic `createMany` for `maintenance.created` and `maintenance.updated`.
- [Multi-tenancy & row-level security](../concepts/multi-tenancy-and-rls.md): `org_isolation` RLS and composite `(org_id, id)` foreign keys.
- [Authorization](../concepts/authorization.md): Route role guards plus service-level building/lease visibility checks.
- [Validation with Zod](../concepts/validation-with-zod.md): Shared request/response contracts in `packages/shared/src/api/maintenance.ts`.

## 13. Tests

- **Domain unit tests**: [`packages/domain/src/maintenance/maintenance.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/maintenance/maintenance.test.ts) — exhaustive `5×5×3` transition matrix, `5×3` assignment matrix, reopen boundary (`6d23h59m`, `7d`, `8d`, `null`), `allowedActions`, `shouldAutoClose`, and `reopenDeadline`.
- **Worker unit tests**: [`apps/worker/src/jobs/autoCloseRequests.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.test.ts) — `0 1 * * *` schedule, closing `>= 7d` requests + `status` event + outbox + `job_runs`, skipping suspended orgs & `< 7d` / already-closed rows, and Redis `withJobLock` concurrency guard.
- **API integration tests**: [`apps/api/test/maintenance/maintenance.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/maintenance/maintenance.int.test.ts) — tenant create + ≤ 3 photos + atomic rollback on bad photo, visibility & filtering, priority/age/cursor pagination, caretaker building scope, cross-org `404`, `assign` validation, full `invalid` transition matrix (`409`), reopen boundary, concurrent moves (`Promise.all`), comments (+ closed `409`), and missing `DELETE` route (`404`); plus [`apps/api/test/role-grants.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/role-grants.int.test.ts) verifying `bm_app` cannot `DELETE` from `maintenance_events`.
- **End-to-end & visual evidence specs**: [`tests/e2e/maintenance.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/maintenance.spec.ts) (tenant creates with photo → landlord assigns → caretaker starts & resolves → tenant sees live Socket.io updates without reload → invalid transition button absent & API returns `409` → tenant closes) and [`tests/e2e/capture-v12-screenshots.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/capture-v12-screenshots.spec.ts) (captures `board`, `drawer`, `request-new`, and `request-detail` at `1440-light`, `390-light`, `390-dark`, and `360-dark`).

```bash
pnpm --filter @bm/domain test
pnpm --filter @bm/worker test
pnpm test:int apps/api/test/maintenance/maintenance.int.test.ts
pnpm test:e2e tests/e2e/maintenance.spec.ts
```

## 14. Try it yourself

1. **Start the local stack**:
   ```bash
   pnpm dev
   ```
2. **Raise a request with a photo (Tenant)**:
   - Sign in as `tenant1@demo.test` in an incognito browser window and navigate to `http://localhost:5173/t/requests/new`.
   - Pick a category, enter a title and description, upload an image via the photo picker, and submit. Stay on `/t/requests/:id`.
3. **Triage and progress live (Landlord + Caretaker)**:
   - In your main browser window, sign in as `landlord@demo.test` and open `http://localhost:5173/l/maintenance`.
   - Click the new request card to open the drawer, assign a caretaker, then click **Start work** and **Mark resolved**.
   - Watch the tenant's open `/t/requests/:id` tab update its status badge, timeline, and resolved close/reopen banner automatically with no page reload.
4. **Break it exercise**:
   - In `apps/api/src/modules/maintenance/maintenance.service.ts`, temporarily remove `FOR UPDATE` from `lockAndFetchRequest`.
   - Run `pnpm test:int apps/api/test/maintenance/maintenance.int.test.ts`.
   - Watch `"two concurrent moves of the same request: exactly one wins, the other is 409"` fail because both racing requests read `status = 'assigned'`, both write `in_progress`, and two `status` events plus two outbox rows are created. Restore `FOR UPDATE` and re-run to confirm green.

## 15. Self-check

<details>
<summary>1. Why can't a staff member move a request directly to <code>assigned</code> using <code>POST /api/maintenance/:id/status</code>?</summary>
Moving from <code>open</code> to <code>assigned</code> requires choosing an active caretaker assigned to that building. Keeping assignment on <code>POST /api/maintenance/:id/assign</code> (<code>maintenanceTargetStatusSchema</code> excludes <code>'assigned'</code>) ensures <code>assignedTo</code> is never null when status is <code>assigned</code>.
</details>

<details>
<summary>2. What happens if a tenant and a caretaker click status buttons on the same request at the exact same millisecond?</summary>
<code>lockAndFetchRequest</code> issues <code>SELECT ... FROM maintenance_requests WHERE org_id = ... AND id = ... FOR UPDATE</code> inside <code>db.$tx</code>. Postgres makes the second transaction wait until the first commits, then the second reads the updated status, fails <code>domainTransition()</code>, rolls back, and returns <code>409 INVALID_TRANSITION</code>.
</details>

<details>
<summary>3. What happens if a tenant tries to reopen a request exactly 7 days (to the millisecond) after <code>resolvedAt</code>?</summary>
It is rejected with <code>409 INVALID_TRANSITION</code>. <code>isWithinReopenWindow</code> in <code>packages/domain/src/maintenance/index.ts</code> checks <code>now.getTime() &lt; resolvedAt.getTime() + 7 days</code> (strictly less than), while <code>shouldAutoClose</code> uses <code>&gt;=</code>, so at the 7-day mark reopen closes and auto-close becomes eligible.
</details>

<details>
<summary>4. Why does <code>createRequest</code> lock <code>files</code> rows <code>FOR UPDATE</code> in sorted UUID order before attaching photos?</summary>
First, locking prevents two concurrent requests from attaching the same uploaded <code>fileId</code> before either commits its <code>maintenance_events</code> row. Second, sorting the UUIDs guarantees a deterministic lock order so two requests referencing the same two photos in opposite order cannot deadlock.
</details>

<details>
<summary>5. What happens if a tenant passes another tenant's <code>fileId</code> or a <code>payment_proof</code> file in <code>photoFileIds</code>?</summary>
<code>validatePhotoFiles</code> queries <code>files</code> filtering <code>kind: 'maintenance_photo'</code>, <code>uploadedBy: ctx.userId</code>, and <code>deletedAt: null</code> inside the transaction. Because the count does not match <code>photoFileIds.length</code>, it throws <code>400 VALIDATION_FAILED</code> and the entire transaction rolls back—leaving zero request, event, or outbox rows.
</details>

<details>
<summary>6. Why does <code>emitMaintenanceUpdated</code> run after <code>db.$tx(...)</code> returns instead of inside the transaction callback?</summary>
Socket.io emissions go over Redis immediately and cannot be rolled back. Emitting inside the transaction would let a client receive <code>maintenance:updated</code> and refetch stale pre-commit data—or receive an update for a transaction that subsequently rolled back.
</details>

<details>
<summary>7. Why does a caretaker assigned to Building B receive <code>404 NOT_FOUND</code> instead of <code>403 FORBIDDEN</code> when requesting a Building A ticket?</summary>
BasaManager never leaks whether a UUID exists outside the caller's scope. <code>assertRequestVisible</code> and <code>FilesService.getFileSignedUrl</code> return <code>404 NOT_FOUND</code> for unassigned buildings, other tenants' leases, and cross-org IDs alike.
</details>

<details>
<summary>8. What happens if a tenant deletes their user account later: are their maintenance requests and photos erased?</summary>
No. Landlords retain maintenance history for property records (<code>maintenance_events</code> even revokes <code>DELETE</code> at the database role level). On account deletion, the user's profile is anonymised to <code>Former user #&lt;short id&gt;</code> while requests, timeline events, and photos remain visible to the landlord.
</details>
