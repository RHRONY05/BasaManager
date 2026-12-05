# Brief V12-backend (for: agy gemini-4-hydrogen-high)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/01-PRODUCT.md` § M, `.agent/04-API.md` § Conventions, § Maintenance, § Socket.io events (`maintenance:updated`), § Outbox event types (`maintenance.created`, `maintenance.updated`), § Scheduled jobs (`autoCloseRequests`), `.agent/03-DATABASE.md` rows `maintenance_requests`, `maintenance_events`, `files` and the seed section, `.agent/02-ARCHITECTURE.md` (module layering, jobs).
Skill: `.claude/skills/backend-standards/SKILL.md` (BasaManager override first).
Mirror existing code: `apps/api/src/modules/payments/` (routes → controller → service, `db.$tx`, membership/role/building scope checks, NOT_FOUND for "exists but not yours", outbox writes in the same tx, realtime emit after commit), `apps/api/src/realtime/emit.ts`, `apps/worker/src/jobs/activateDueLeases.ts` + `jobs/index.ts` (Redis lock + `job_runs`).

## Goal
The six maintenance routes, realtime updates and the `autoCloseRequests` job work, with tests, and the seed has 5 requests.

## Contracts (already on the branch — use, do not change)
- `packages/shared/src/api/maintenance.ts` (request/response schemas)
- `packages/domain/src/maintenance` (`transition`, `assign`, `allowedActions`, `shouldAutoClose`)
- Failing integration tests written for you by the test designer: `apps/api/test/maintenance/*.int.test.ts`. **Do not edit them.** If one looks wrong, stop and explain in your reply.

## Scope — files you may create or change
- `apps/api/src/modules/maintenance/**` (new) and its mount in `apps/api/src/app.ts` (or wherever other modules are mounted)
- `apps/api/src/modules/files/files.service.ts` only if maintenance photo access is missing a rule (tenant of the request's lease, landlord, caretaker assigned to the building)
- `apps/api/src/realtime/emit.ts` (add `emitMaintenanceUpdated`)
- `apps/worker/src/jobs/autoCloseRequests.ts` (+ `.test.ts`) and `apps/worker/src/jobs/index.ts`
- `apps/api/prisma/seed.ts` / `seed-repo.ts`: 5 maintenance requests across statuses (03 seed section), each with events
- unit tests next to new files (`*.service.test.ts`, `*.controller.test.ts`) like the payments module has
**Do not touch:** `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/**`, `packages/**`, `apps/web/**`, `tests/e2e/**`, `.agent/**`, infra, CI.

## Behaviour
- `POST /maintenance` (tenant, own active lease only): validates ≤3 `photoFileIds`, each must be a `maintenance_photo` file in the same org uploaded by this user and not already attached; creates the request (building/unit from the lease), a `created` event, one `photo` event per file; outbox `maintenance.created` (payload: requestId, title, unitLabel, link `/l/maintenance?request=<id>`), all in one `db.$tx`. 201 with the request.
- `GET /maintenance` filters per 04; tenant sees only requests on own leases; caretaker only assigned buildings; `assignedToMe` = caretaker's membership; cursor pagination (`nextCursor` = id of last item returned); default order: priority (urgent first) then oldest first (M4 "by priority and age").
- `GET /maintenance/:id`: request + events timeline (oldest first) + `allowedActions` from the domain for the caller's role. Not visible → 404 NOT_FOUND.
- `POST /maintenance/:id/assign` (L, C): `membershipId` must be an active caretaker membership assigned to the request's building, else 422/VALIDATION or 404 per conventions; domain `assign`; `assigned` event; outbox `maintenance.updated` to the tenant.
- `POST /maintenance/:id/status`: lock the request row (`SELECT … FOR UPDATE`), domain `transition` with `clock.now()`; invalid → 409 `CONFLICT` code `INVALID_TRANSITION`; set `resolvedAt`/`closedAt`, `reopenCount += 1` on reopen (and clear `resolvedAt`); `status` event with from/to and note as body; outbox `maintenance.updated` (to tenant for staff actions; to assignee/landlord for tenant actions).
- `POST /maintenance/:id/comments` (L, C, T own; not on `closed` → 409 INVALID_TRANSITION): `comment` event with optional `fileId` (same photo rules); outbox `maintenance.updated` to the other side.
- After each commit: `maintenance:updated` `{requestId, status, eventId}` to rooms `request:<id>` and `building:<buildingId>` (room auth already exists in `apps/api/src/realtime/io.ts`).
- Worker `autoCloseRequests` daily 01:00 Asia/Dhaka: closes `resolved` requests with `shouldAutoClose` true, writes a `status` event (actor = system per existing conventions, check how other jobs record a system actor; if none, use the request's creator and note "Closed automatically after 7 days") and outbox `maintenance.updated`; idempotent; Redis lock + `job_runs` like the other jobs.
- Caretakers can't delete anything; no delete routes.

## Must pass (the lead runs these and sends you failures)
- `pnpm typecheck && pnpm lint && pnpm test && pnpm test:int` — including the test designer's maintenance tests, unchanged.
- Coverage thresholds (api 80% lines).

## Do not
- Change contracts or the test designer's tests; add dependencies; log request bodies; use `Date.now()`/`new Date()` in services (use `clock.now()`); use `any` or unexplained `as`.

## When done, reply with
1. Files created/changed. 2. Ambiguities in the docs. 3. Anything not finished. Do not commit.

## Notes from the test designer (tests are the spec where 04 was silent)
Tests: `apps/api/test/maintenance/maintenance.int.test.ts` (88 tests, commit 073c880). Run only them with `npx vitest run -c vitest.int.config.ts apps/api/test/maintenance`. The tests pin: invalid transition = 409 `error.code INVALID_TRANSITION`; bad assign target = 400 `VALIDATION_FAILED` or 404; photo problems (other user's, wrong kind, other org, attached already, duplicate, >3) = 400 `VALIDATION_FAILED`; tenant assigning / staff creating = 403 `FORBIDDEN`; order urgent, normal, low then oldest, id tiebreak; assigning resolved/closed = 409; non-UUID id = 400; create + comment = 201, assign + status = 200 with the request envelope, comment returns the event envelope; `allowedActions` in domain order. You also write `apps/worker/src/jobs/autoCloseRequests.test.ts` (mocked unit test like the other job tests).
