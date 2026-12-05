# Brief V14-docs (for: agy gemini-4-hydrogen-high)
You cannot run any shell commands: only read and edit files inside D:/Projects/bm-wt/V14. Do not commit.

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/10-LEARNING.md` (feature page template, all 15 sections), `.agent/08-TASKS.md` task V14, `.claude/skills/visual-diagram/SKILL.md`. Mirror `docs/features/maintenance.md`, `docs/features/notices.md` and their `docs/diagrams/**/*.svg`.

## Goal
`docs/features/dashboards-and-reports.md` and `docs/features/admin.md` explain exactly what the code on this branch does.
- Dashboards: every figure and its exact SQL meaning (billed / collected / outstanding / overdue / occupancy / open requests, caretaker readings missing / pending claims / my requests, tenant dues / latest notice) — read `apps/api/src/modules/dashboards/dashboards.service.ts`; the hand-computed seed figures in `apps/api/prisma/seed.ts` and `apps/api/test/seed.int.test.ts` as the worked example.
- Reports: on-demand statement → `files` placeholder + `pdf.render` outbox → `renderStatements` worker job (Puppeteer) → `202 rendering` until ready → signed URL; `monthlyStatements` job on the 1st (idempotency via dedupe key, suspended orgs skipped) → `statement.monthly` email.
- Admin: org list from the `admin_org_overview` view, health from `admin_health` + `admin_outbox_counts` (security_barrier views owned by bm_owner, gated on `app.is_admin`), why the admin context reads zero rows from financial/personal tables (prove with `apps/api/test/admin/admin-rls.int.test.ts`), suspend/reactivate (`org.suspended` outbox email; 423 ORG_SUSPENDED on every org route; the web SuspendedPage; cron jobs skip suspended orgs), `isPlatformAdmin` on `/me`.

## Scope
`docs/features/dashboards-and-reports.md`, `docs/features/admin.md`, `docs/diagrams/dashboards/*.svg`, `docs/diagrams/admin/*.svg` (L0, L1, L2 each), `docs/overview/data-map.md`, `docs/learning-path.md`, the VitePress sidebar in `apps/docs/.vitepress/config.ts` if feature pages are listed there, and `docs/concepts/pdf-generation.md` (statements part). Mermaid sequence diagrams: statement generate → render → download; admin suspend → outbox email → tenant sees suspended page. Code walk, edge cases with the proving tests, self-check in `<details>`. Never describe code that does not exist.
**Do not touch:** code, tests, `.agent/**`.

## When done, reply with
Files changed, and any place where code and 01/04/06/03 disagree.
