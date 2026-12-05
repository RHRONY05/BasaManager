# V12 review fixes — backend (for: agy gemini-4-hydrogen-high, conversation cc1bbc98)

Read `.agent/briefs/V12-review.md`. Fix findings 1 (API part), 5, 6, 7, 8 (API part), 9, 12, 13. You cannot run commands; only edit files. Do not commit.

## Contracts decided by the lead (already written into .agent/04-API.md — use exactly)
- `GET /me` memberships: `{membershipId, orgId, orgName, role, status}`. Add `membershipId: m.id` in `apps/api/src/modules/users/users.service.ts` getMe; add **required** `membershipId: uuidSchema` to the membership schema in `packages/shared` (find `userMembershipSchema` or equivalent). Add an integration assertion that GET /me returns membershipId (in the existing users/me int test file).
- `GET /maintenance`: new optional query `active` (boolean, `booleanQuerySchema`) in `listMaintenanceQuerySchema`; `active=true` means status in (open, assigned, in_progress, resolved). If both `status` and `active` are given, `status` wins. Service applies it in the where clause. Add int tests.
- Reopen (`to:'open'`) clears the assignee (`assignedTo` null). Add int test: after reopen, assignee null; the previously assigned caretaker can `/assign` themselves.
- Auto-close event: keep `actor_id` = createdBy (NOT NULL column, no migration), but set the event `body` to exactly `Closed automatically after 7 days` (check current value) and add `meta`/flag only if an existing JSON column exists — do NOT change schema. The web will render a system label for that body.
- Staff notification links: in `apps/worker/src/jobs/deliverOutbox.ts` for `maintenance.*` events, set the per-recipient link by role like payments does (~line 492): `${role === 'caretaker' ? '/c' : '/l'}/maintenance?request=${requestId}` in both the explicit-recipients branch and the resolveStaffForBuilding branch; keep `?request=`. Unit test: caretaker recipient gets `/c/maintenance?request=<id>`.
- Finding 9: add int cases in `apps/api/test/maintenance/maintenance.int.test.ts` (new describe block; do not edit existing tests) for `GET /files/:id/url` on a maintenance_photo: co-tenant same lease 200, tenant other lease same building 404, other-org tenant 404, caretaker other building 404, caretaker of building 200.
- Finding 12: do the visibility check with a plain read before `FOR UPDATE`, then lock.
- Finding 13: count per-request failures; job_runs status `failed > 0 ? <status other jobs use for partial, check jobs/*.ts and the job_runs check constraint in migrations> : 'ok'`, `details.failed`.
- Regenerate nothing by command: update `docs/reference/openapi.json` by hand only if trivial, else tell me and I'll run `pnpm openapi`.
- Update `docs/features/maintenance.md` state section/code walk for reopen-clears-assignee, caretaker links, active filter.

Scope: apps/api/**, apps/worker/**, packages/shared/**, docs/features/maintenance.md. Not apps/web, not tests/e2e, not .agent.
Reply with files changed.
