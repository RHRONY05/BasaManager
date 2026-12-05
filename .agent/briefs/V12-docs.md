# Brief V12-docs (for: agy gemini-4-hydrogen-high)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/10-LEARNING.md` (all of it: feature page template, diagram rules), `.agent/08-TASKS.md` task V12 (docs line), `.claude/skills/visual-diagram/SKILL.md` (clean style for SVGs; Mermaid for state and sequence diagrams).
Mirror: `docs/features/notifications.md` and `docs/features/payments.md` (structure, depth, code-walk links, `<details>` self-check), `docs/diagrams/notifications/*.svg` (SVG style).

## Goal
`docs/features/maintenance.md` explains the maintenance feature exactly as the code on this branch implements it, with all 15 template sections, so the owner can explain and debug it.

## Scope — files you may create or change
- `docs/features/maintenance.md` (replace the stub)
- `docs/diagrams/maintenance/l0-maintenance.svg`, `l1-maintenance.svg`, `l2-status-change.svg` (new)
- `docs/overview/data-map.md` (maintenance rows), `docs/concepts/realtime-socketio.md` (the `request:<id>` room, only if it is missing), `docs/learning-path.md` (tick-box line for maintenance if the file lists features)
**Do not touch:** any code, tests, `.agent/**`.

## Must contain
- The status state diagram in **Mermaid** (`stateDiagram-v2`) with every allowed move and who may make it (from `packages/domain/src/maintenance/index.ts`), plus the 7-day reopen window and auto-close.
- L0, L1 (SVG), L2 of the status-change path (lock row → domain transition → event → outbox → commit → socket emit).
- Sequence diagrams (Mermaid): tenant creates a request with photos; staff change status and the tenant's open page updates live; failure path: invalid transition → 409.
- Code walk with real paths/functions only (read `apps/api/src/modules/maintenance/**`, `apps/worker/src/jobs/autoCloseRequests.ts`, `apps/web/src/pages/**` maintenance/requests pages, `apps/web/src/lib/api/maintenance.ts`). Never describe code that does not exist.
- Data map, lifecycle (requests are never deleted; events append-only; photos as `files` rows kind `maintenance_photo`; what happens at lease end and account deletion per `03-DATABASE.md`).
- Edge cases table with the test proving each (names from `apps/api/test/maintenance/*.int.test.ts`, `packages/domain/src/maintenance/*.test.ts`, `tests/e2e/maintenance.spec.ts`): concurrent status changes, reopen boundary, auto-close idempotency, caretaker of another building, cross-org, photo of another user.
- Screenshots from `docs/public/screenshots/maintenance/` embedded where they help.

## Must pass (the lead runs)
`pnpm docs:check` (15 headings, svg and repo paths resolve, no dead links) and Prettier.

## When done, reply with
Files changed, and any place where the code and the docs (04/06/01) disagree. Do not commit.
