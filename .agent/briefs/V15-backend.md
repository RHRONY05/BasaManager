# Brief V15-backend (builder: agy gemini-4-hydrogen-xhigh, or a Claude subagent while Hydrogen is out of quota)

If you are agy: you cannot run shell commands (they are denied and end your turn): only read and edit files. The lead runs the checks.

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/01-PRODUCT.md` § T3, A8, `.agent/07-BILLING.md` § Rule 2b and § Rule 7 (+ worked examples), `.agent/04-API.md` § Auth & account (`DELETE /me`), § Leases (`notice`, `settlement-preview`, `end`), § Outbox (`lease.ended`, `pdf.render`), § Scheduled jobs (`retention`), § Socket rooms, `.agent/03-DATABASE.md` (leases, deposits/ledger, lifecycle & retention table, account deletion / anonymisation, files), `.agent/08-TASKS.md` V15 (issues #37 part 2, #40, outbox retention). `gh issue view 37` / `40` text is summarised in 08.
Skill: `.claude/skills/backend-standards/SKILL.md` (override first).
Mirror: `apps/api/src/modules/leases/**` (lease services, `db.$tx`, scope checks), `apps/api/src/modules/billing/**` (bill generation/issue, proration), `apps/api/src/modules/payments/**` (deposits/ledger), `apps/api/src/modules/users/**` and `auth/**` (re-auth with argon2, sessions), `apps/api/src/realtime/io.ts` (`leaveBuildingRooms`, `joinStaffRooms`), `apps/worker/src/jobs/renderStatements.ts` + `apps/worker/src/pdf/statement.template.ts` (pdf.render consumer — add the `settlement` kind), `apps/worker/src/jobs/retention.ts` (+ its test).

## Goal
Move-out (notice → settlement preview → end lease with Rule 7 settlement and a settlement PDF), account deletion with anonymisation, and the remaining retention work — exactly as the failing tests specify.

## The spec = the failing tests (commit a58b3df) — do not edit them
- `packages/domain/src/billing/moveOut.test.ts` (16) — add `computeMoveOutSettlement` to `packages/domain/src/billing/index.ts` (shapes in the test header; composes Rule 2b proration, never prorates electricity, calls the existing `computeSettlement`; throws `VALIDATION_FAILED` on bad date/money).
- `apps/api/test/move-out/{fixture.ts,notice,settlement,realtime}.int.test.ts`
- `apps/api/test/account/delete-account.int.test.ts`
- `apps/api/test/retention/retention-v15.int.test.ts`
If one looks wrong, stop and explain instead of editing it.

## Notes from the test designer (decisions; follow them)
1. `POST /leases/:id/notice {moveOutDate}` — landlord or a tenant of the lease; sets status `notice`, `notice_date` = today (Dhaka), `end_date` = moveOutDate; returns `{id, status, noticeDate, moveOutDate}`; 409 unless `active`; 400 bad date / before today / before lease start.
2. `GET /leases/:id/settlement-preview?moveOutDate=[&moveOutReading=]` landlord only, read-only. `POST /leases/:id/end {moveOutDate, moveOutReading?}` landlord only, from `active`|`notice`, else 409. Settlement object + the one-transaction contents are in the `settlement.int.test.ts` header. Draft move-out-month bill → rewritten and issued (same id); already-issued bill kept (`finalBill` null); submeter unit requires integer `moveOutReading` ≥ previous reading else 400; deposit entries `applied_to_dues` = min(held, dues), `refunded` = rest; tenant memberships → `removed` unless they have another live lease; outbox rows (org_id set): `lease.ended {leaseId}` and `pdf.render {kind:'settlement', leaseId}`. Bills are left as they are (no auto-paid, no `ended_with_dues` → `ended` flip).
3. #40: after commit, end calls `leaveBuildingRooms(userId, [buildingId], requestIdsOfLease)` per former tenant user, only if that tenant has no other live lease in that building.
4. `DELETE /api/me {password, confirmation:'DELETE'}`: confirmation first (400 VALIDATION_FAILED), then password (401 INVALID_CREDENTIALS, also for an account with no password), then org owner (409 LANDLORD_MUST_TRANSFER, nothing changed); 200 `{data:{deleted:true}}`. Anonymise per 03: email `deleted+<id>@invalid`, name `Former user #<first 8 of id>`, phone/password hash null, `deleted_at` set; delete sessions, oauth accounts, push subscriptions, notification preferences, auth tokens; memberships `removed`; `caretaker_buildings` deleted; documents (+ files rows + stored objects) the user uploaded and `nid_front`/`nid_back` of leases where the user is the only tenant; keep agreements and co-tenant NIDs; bills, payments, maintenance, leases stay. Concurrent deletes → 200 + 401. Clear the auth cookies on success.
5. `runRetention` also returns `{orphanFilesDeleted, outboxRowsDeleted, sessionsDeleted, authTokensDeleted}` (+ `job_runs.details`): orphan files = kind `document`|`maintenance_photo`|`payment_proof`, `created_at` > 24 h old, unreferenced by `documents.file_id`, `maintenance_events.file_id`, `payments.proof_file_id` (delete row + stored object, retry on storage failure like the documents part); never system PDF kinds; skip suspended orgs. Done outbox rows > 30 days deleted; pending/processing/failed kept. Sessions expired > 60 days and expired auth tokens deleted. Extend `apps/worker/src/jobs/retention.test.ts` mocks (don't weaken assertions).
6. Settlement PDF: `pdf.render` `kind:'settlement'` rendered by the same worker consumer as statements (`settlement.template.ts`: Rule 7 breakdown, deposit applied/refunded, amount owed), stored as `files.kind = settlement_pdf`; landlord and the former tenant can download via `GET /files/:id/url` (202 rendering until ready).

## Scope
`packages/domain/src/billing/**` (+ index), `packages/shared/src/api/{leases,auth}.ts` (+ OpenAPI in `scripts/openapi.mjs`; the lead regenerates `docs/reference/openapi.json`), `apps/api/src/modules/{leases,users,auth,files}/**`, `apps/api/src/realtime/**`, `apps/worker/src/jobs/{renderStatements,retention}.ts` (+ tests), `apps/worker/src/pdf/settlement.template.ts` (+ test), `apps/worker/src/jobs/deliverOutbox.ts` + `emails/**` for `lease.ended` if not handled yet. A migration only if a test truly needs a column/constraint that doesn't exist — then stop and explain first.
**Do not touch:** the failing tests above, `apps/web/**`, `tests/e2e/**`, `.agent/**`, docs.

## Must pass
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:int` with the tests above unchanged.

## When done, reply with
Files changed, decisions taken, anything not finished. Do not commit.
