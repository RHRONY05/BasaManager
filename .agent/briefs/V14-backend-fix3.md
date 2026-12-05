# Brief V14-backend-fix3 (same conversation)
You cannot run any shell commands: only read and edit files. Do not commit.
Lead results after fix2: unit 1038/1038, lint 0 errors, int 737/738. Two failures:

1. Typecheck: `apps/api/prisma/seed-repo.ts(337,7): error TS2322: Type 'number' is not assignable to type '4000 | 1000 | 2000 | 5000 | 3000'.` Fix the type (use the literal union / `as const` from the source of that type), don't cast to any.
2. `apps/api/test/reports/statement-download.int.test.ts` > "returns 202 rendering before the worker fills the file row and 200 signed URL afterward":
   `AssertionError: expected { claimed: 0, rendered: 0, … } to deeply equal { claimed: 1, rendered: 1, skipped: 0, failed: 0 }` at line 68.
   `runRenderStatements` claims no row in that test. Compare how the test inserts / queues the `pdf.render` outbox row (via `POST /reports/statements`) with what `renderStatements.ts` selects: status, `next_attempt_at`/`available_at` vs `ctx.now()` (the test may pin a clock), `payload->>'kind'`, the org filter (active org only), the role the worker prisma connects as and its RLS/grants on `outbox` and `files`. Fix the real cause in the job (or in the test only if the test you wrote is wrong — explain which). Also make sure `monthlyStatements`-queued rows (uploaded_by null) are claimed by the same query.
Reply with the root cause and files changed.
