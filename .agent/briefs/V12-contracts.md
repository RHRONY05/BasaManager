# Brief V12-contracts (for: agy gemini-4-hydrogen-xhigh)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/01-PRODUCT.md` § M (M1–M4), `.agent/04-API.md` § Conventions and § Maintenance, `.agent/03-DATABASE.md` rows `maintenance_requests`, `maintenance_events`, `files`, `.agent/09-TESTING.md` (Unit row: maintenance state machine), `.agent/08-TASKS.md` task V12.
Existing code to mirror: `packages/shared/src/api/payments.ts` (schema style, OpenAPI registration), `packages/shared/src/enums.ts` (maintenance enums already exist), `packages/domain/src/billing/` (domain style, pure functions, tests next to code), `scripts/openapi.mjs` (route registration).

## Goal
The shared contracts and the pure maintenance state machine exist, are exported and fully unit-tested, so the backend, the frontend and the test designer can build against them.

## Scope — files you may create or change
- `packages/shared/src/api/maintenance.ts` (new) + export from `packages/shared/src/index.ts`
- `packages/domain/src/maintenance/**` (new) + export from `packages/domain/src/index.ts`
- `scripts/openapi.mjs` and the regenerated `docs/reference/openapi.json` (register the 6 maintenance routes exactly like the payments routes are registered)
**Do not touch:** `apps/**`, `apps/api/prisma/**` (the tables already exist), `.agent/**`, infra, CI.

## Contracts to define (`packages/shared/src/api/maintenance.ts`)
Follow `04-API.md` § Maintenance exactly:
- `createMaintenanceRequestSchema`: `{ leaseId: uuid, category: maintenanceCategorySchema, priority: maintenancePrioritySchema (default 'normal'), title: string 3..120 trimmed, description: string 1..2000 trimmed, photoFileIds: uuid[] max 3, default [] }`
- `listMaintenanceQuerySchema`: `{ status?, buildingId?, priority?, assignedToMe?: boolean from 'true'|'false', cursor?, limit? }` (reuse the cursor/limit helpers from `common.ts`)
- `assignMaintenanceSchema`: `{ membershipId: uuid }`
- `maintenanceStatusChangeSchema`: `{ to: 'in_progress' | 'resolved' | 'closed' | 'open', note?: string ≤ 1000 trimmed }`. `to: 'open'` from `resolved` is the tenant's "reopen". `assigned` is reached only through `/assign`, so `to` never accepts it (lead decision, recorded in 04).
- `maintenanceCommentSchema`: `{ body: string 1..2000 trimmed, fileId?: uuid }`
- Response schemas: `maintenanceRequestResponseSchema` (id, buildingId, buildingName, unitId, unitLabel, leaseId, createdBy {id, fullName}, category, priority, title, description, status, assignee {membershipId, fullName} | null, resolvedAt, closedAt, reopenCount, createdAt, updatedAt, photoFileIds, canReopenUntil (ISO | null)), `maintenanceEventResponseSchema` (id, kind, actor {id, fullName}, fromStatus, toStatus, body, fileId, createdAt), detail = request + `events[]` + `allowedActions: Array<'assign'|'start'|'resolve'|'close'|'reopen'|'comment'>` for the caller, list = `{ items, nextCursor }`.
- Export TS types for each (`z.infer`).

## Domain (`packages/domain/src/maintenance/`)
Pure, no I/O, time passed in (never `Date.now()`):
- `type Actor = 'landlord' | 'caretaker' | 'tenant'`
- `transition(current: MaintenanceStatus, to: MaintenanceStatus, ctx: { actor: Actor; now: Date; resolvedAt: Date | null; hasAssignee: boolean }): { ok: true; status } | { ok: false; code: 'INVALID_TRANSITION' }`
  Rules (01 M2 + 04), one step forward at a time: staff (landlord, caretaker): `assigned→in_progress`, `in_progress→resolved`, `resolved→closed`. Tenant: `resolved→closed`, and `resolved→open` (reopen) only while `now < resolvedAt + 7 days`. `open→assigned` happens only through `assign(...)` below, never through `transition`. Everything else (backwards moves by staff, skipping a step, anything from `closed`, same→same, tenant moving forward) is invalid.
- `assign(current, ctx: { actor })`: allowed for staff when status is `open`, `assigned` or `in_progress`; returns the new status (`open→assigned`, otherwise unchanged = reassignment). Tenant or other statuses → `INVALID_TRANSITION`. (`hasAssignee` in ctx can be dropped if unused.)
- `allowedActions(status, ctx)` returning the action list used by the API's `allowedActions` (so the UI shows only valid buttons — AC: invalid buttons aren't shown).
- `shouldAutoClose(status, resolvedAt, now): boolean` (resolved and `now >= resolvedAt + 7 days`).
- `REOPEN_WINDOW_DAYS = 7`, `AUTO_CLOSE_DAYS = 7`.

## Must pass
- Unit tests in `packages/domain/src/maintenance/*.test.ts`: **every** (from, to, actor) combination — table-driven over all 5×5 statuses × 3 actors, asserting valid ones succeed and every other one returns `INVALID_TRANSITION`; reopen at 6d23h59m OK, at exactly 7d rejected; auto-close boundary; `allowedActions` for each status × actor.
- Schema tests in `packages/shared/src/maintenance.test.ts` (title/description bounds, >3 photos rejected, `to: 'assigned'` rejected).
- Domain coverage stays ≥ 95%.
- The lead will run: `pnpm typecheck && pnpm lint && pnpm test`.

## Do not
- Make product decisions beyond the rules above; add dependencies; touch `apps/**`; use `any` or unexplained `as`.

## When done, reply with
1. Files created/changed. 2. Anything ambiguous in the docs. 3. Anything not finished. Do not commit.
