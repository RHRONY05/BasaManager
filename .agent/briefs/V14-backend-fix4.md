# Brief V14-backend-fix4 (same conversation)
You cannot run any shell commands: only read and edit files. Do not commit.
Lead results after fix3: typecheck OK (api/worker/shared), V14 int 86/86, worker unit 66/66.

The lead ran `pnpm --filter @bm/api db:migrate && pnpm --filter @bm/api db:seed` against a FRESH database. It fails (and also fails on main, so this is older than V14 — fix it anyway):
```
PrismaClientValidationError: Invalid `tx.unit.create()` invocation in apps/api/prisma/seed-repo.ts:99:29
  data: { orgId, buildingId, label: "1A", floor: 1, type: "family_flat", defaultRentPoisha: 1200000n, electricityMode: "submeter",
          charges: { create: [ { orgId, name: "Service charge", amountPoisha: 100000n }, … ] } }
Unknown argument `orgId`. Available options are marked with ?.
```
(Prisma's nested create of `charges` doesn't take `orgId` the way it's written — check the generated model / relation for unit charges and how the API's unit service creates charges with org_id under RLS, and do the same.)

Do:
1. Make `seed.ts` run cleanly from an empty migrated database, and a second run be a no-op (idempotent). Walk the whole seed for similar Prisma shape errors, not just this one.
2. Add `apps/api/test/seed.int.test.ts`: run the seed's main logic (export a `runSeed(env|db)` function from seed.ts if needed, keep the CLI entry working) against the int test database with a fixed clock, then call `GET /api/dashboard/landlord`, `/dashboard/caretaker`, `/dashboard/tenant` as the seeded users and assert the hand-computed figures from your comment block (billed 13,986,000; collected; outstanding; overdueCount for the pinned day; occupancy 8/10; openRequests urgent 2 / normal 1 / low 0; pendingClaims 1). Pin the clock so overdueCount is deterministic. Run it twice to prove idempotency (second run doesn't duplicate bills/payments).
Reply with root cause(s) and files changed.
