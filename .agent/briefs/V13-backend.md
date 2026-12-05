# Brief V13-backend (for: agy gemini-4-hydrogen-xhigh)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/01-PRODUCT.md` § N5 and § D (D1–D3) and "Out of scope", `.agent/04-API.md` § Conventions, § Notices, documents, files, § Socket.io events (`notice:posted`), § Outbox event types (`notice.posted`), § Scheduled jobs (`retention`: documents part), `.agent/03-DATABASE.md` rows `notices`, `documents`, `files`, the RLS policies `no_caretaker` / `no_caretaker_documents`, the lifecycle table (lease ends: documents kept 365 days; account deletion), `.agent/02-ARCHITECTURE.md` (Files: Cloudinary authenticated uploads, local driver, signed URLs), `.agent/09-TESTING.md` (Roles bullet: caretaker document invisibility).
Skill: `.claude/skills/backend-standards/SKILL.md` (override first).
Mirror: `apps/api/src/modules/maintenance/` (V12, same layering, `db.$tx`, scope checks, outbox + realtime emit after commit), `apps/api/src/modules/files/` (storage driver interface, sniffing, signed URLs), `apps/worker/src/jobs/autoCloseRequests.ts` (job pattern with `withJobLock` + `job_runs`).

## Goal
Notices (N5) and tenant documents (D1–D3) work end to end on the API, with caretakers never able to see documents, and deleted documents removed from storage.

## Contracts
- Shared: add `packages/shared/src/api/notices.ts` and `packages/shared/src/api/documents.ts` (+ exports, + OpenAPI registration in `scripts/openapi.mjs`, regenerate `docs/reference/openapi.json`). Shapes: notice `{id, buildingId, buildingName, title (3..120), body (1..5000), pinned, expiresAt|null, createdBy {id, fullName}, createdAt, updatedAt}`; create `{buildingId, title, body, pinned=false, expiresAt?}` (expiresAt must be in the future); patch = partial of title/body/pinned/expiresAt. Document `{id, leaseId, kind ('nid_front'|'nid_back'|'agreement'|'other'), fileId, mime, sizeBytes, uploadedBy {id, fullName}, createdAt}`; create `{kind, fileId}`.
- Failing integration tests written by the test designer: `apps/api/test/notices/*.int.test.ts`, `apps/api/test/documents/*.int.test.ts`. **Do not edit them.** If one looks wrong, stop and explain.

## Scope — files you may create or change
`packages/shared/src/api/{notices,documents}.ts` + index + tests, `scripts/openapi.mjs`, `docs/reference/openapi.json`, `apps/api/src/modules/notices/**`, `apps/api/src/modules/documents/**`, `apps/api/src/app.ts` (mount), `apps/api/src/modules/files/**` (document kind rules, storage delete), `apps/api/src/realtime/emit.ts` (`emitNoticePosted`), `apps/worker/src/jobs/retention.ts` (+ test, + `jobs/index.ts`) for the documents part of the `retention` job only (other retention parts may be stubs that log "not in V13" only if they don't exist yet — check first), seed (2 notices per 03), unit tests next to new files.
**Do not touch:** `apps/api/prisma/schema.prisma` and existing migrations (tables + RLS already exist; if you truly need a migration, stop and explain), `apps/web/**`, `tests/e2e/**`, `.agent/**`.

## Behaviour
- `GET /notices?buildingId=`: landlord all org buildings; caretaker assigned buildings; tenant only buildings of own live leases. Active only (not `deleted_at`, not expired by `clock.now()`), pinned first then newest.
- `POST /notices`: landlord, or caretaker assigned to that building; outbox `notice.posted` to tenants of the building with live leases (one row, recipients resolved by the worker per V11 conventions — check how `deliverOutbox` resolves `notice.posted`), emit `notice:posted {noticeId}` to `building:<id>` after commit. 201.
- `PATCH /notices/:id`: same permission (caretaker only for assigned building); `DELETE` soft-deletes (`deleted_at`). Caretakers can't delete anything per 01 roles → **`DELETE /notices/:id` is landlord-only** (04 says L, C(assigned) for the group; 01 wins: caretakers "cannot delete anything"; record this as a lead decision in your reply). Not visible → 404.
- `GET /leases/:id/documents`: landlord, or the tenant of that lease; caretaker → 404 (and RLS must also hide rows: never rely on the service alone). `POST /leases/:id/documents`: landlord or that tenant; `fileId` must be a `document`-kind file uploaded by the caller in this org and not already attached. 201.
- `DELETE /documents/:id`: landlord only (D3): in one flow delete the DB rows (document, then its file row) and the storage object (Cloudinary `destroy` with the right `resource_type`/`type: authenticated`; local driver unlink). If the storage delete fails, keep a record for retry (the `retention` job retries failed object deletes per 04 — check 03 for a column/table that records this; if none exists, stop and explain rather than inventing schema).
- File URLs for documents (`GET /files/:id/url`): landlord or the lease's tenant only; caretaker 404; admin 404. Signed, 5 min, never logged.
- `POST /files` with `kind=document`: PDF/JPG/PNG only by content sniffing, ≤ 5 MB, otherwise 415 `UNSUPPORTED_MEDIA_TYPE` / 413 per 04.
- `retention` job (documents part): documents of leases ended > 365 days ago → delete DB rows + storage objects, retry failed object deletes; Redis lock + `job_runs`; idempotent.

## Must pass (the lead runs these and sends you failures)
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:int` including the test designer's tests unchanged; api coverage ≥ 80% lines.

## When done, reply with
1. Files created/changed. 2. Ambiguities / lead decisions taken. 3. Anything not finished. Do not commit.

## Notes from the test designer (tests are the spec where 04 was silent) — commit 0ecaac8
Tests: `apps/api/test/notices/notices.int.test.ts` (21), `apps/api/test/documents/documents.int.test.ts` (25), `apps/api/test/documents/retention.int.test.ts` (2). Run: `npx vitest run -c vitest.int.config.ts apps/api/test/notices apps/api/test/documents`.
- Retention interface: `runRetention(ctx: JobContext): Promise<{ documentsDeleted: number }>` exported from `apps/worker/src/jobs/retention.ts`; deletes documents (row + files row + stored object) of leases with `end_date` more than 365 days before `ctx.now()` (ended and ended_with_dues), keeps active and ≤ 365 days; idempotent. Also write its mocked unit test next to it.
- `POST /files kind=document` by a caretaker or a platform admin without membership → 403/404 (today it returns 201: fix).
- DELETE /notices/:id: assigned caretaker 403, unassigned caretaker / other org 404, tenant 403; success 200 or 204. GET /notices for a building the caller cannot see → 200 empty list. Exactly one `notice.posted` outbox row per notice with `payload.noticeId`, same tx.
- Attaching an already-attached file → 409 CONFLICT (also concurrent: one 201, one 409). Bad fileId (missing, wrong kind, other uploader, other org) → 400 or 404.
- Document delete removes the documents row, the files row and the stored object; the old signed URL then 404s. Tenant deleting own → 403; caretaker / other tenant / other org → 404.
- Lead decision (AC "caretaker gets 404 for a document URL copied from the landlord"): the app URL `GET /files/:id/url` returns 404 for caretakers; the signed URL itself is a 5-minute bearer link by design (V9), invalid after expiry or deletion.
