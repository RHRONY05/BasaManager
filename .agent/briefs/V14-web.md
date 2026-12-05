# Brief V14-web (for: agy gemini-4-hydrogen-high)

You cannot run commands in this session: only read and edit files. The lead runs install, typecheck, lint and tests and sends you the failures.

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/06-UI.md` (shell, line 36 suspended org, `/l` Dashboard, `/l/reports`, § Caretaker `/c` Today, § Tenant `/t` Home, § Admin `/a` and `/a/health`), `.agent/design/README.md`, the artboards `.agent/design/{desktop,mobile}/05-dashboard*.html`, `06-dashboard-first-run.html`, `15-tenant-home-due*.html`, `16-tenant-home-paid.html`, `17-tenant-home-overdue.html`, `24-admin-orgs.html`, `.agent/04-API.md` § Reports & dashboards and § Admin.
Skills (read the override + rules sections): `.claude/skills/frontend-implementation`, `.claude/skills/mobile-layout-qa`, `.claude/skills/ui-states`.
Mirror: `apps/web/src/pages/landlord/MaintenancePage.tsx`, `apps/web/src/pages/landlord/NoticesPage.tsx` (query options, skeletons, error states, i18n), `apps/web/src/lib/router/preload.ts`, existing e2e specs `tests/e2e/maintenance.spec.ts`, `tests/e2e/notices.spec.ts`, `tests/e2e/layout.spec.ts`, `tests/e2e/states.spec.ts`.

## Goal
The landlord dashboard, caretaker Today, tenant Home, landlord Reports, admin Organisations and admin Health pages work against the V14 API, match the design at 1440×900 and 390×844, and pass the layout and states audits.

## Contracts (already on this branch)
`packages/shared/src/api/{dashboards,reports,admin}.ts`; routes per 04. Use them; do not change them (if something is missing, stop and explain).

## Scope — files you may create or change
`apps/web/src/pages/landlord/DashboardPage.tsx` (replace the placeholder), `apps/web/src/pages/landlord/ReportsPage.tsx`, `apps/web/src/pages/caretaker/TodayPage.tsx` (+ test), `apps/web/src/pages/tenant/HomePage.tsx`, `apps/web/src/pages/admin/**` (Organisations, Health, suspend/reactivate dialog with reason), a full-page suspended screen (`apps/web/src/pages/shared/SuspendedPage.tsx`) shown for a suspended org membership with sign-out and org switcher only, routes + preload + nav entries, `apps/web/src/lib/api/**` query options for the new endpoints, `apps/web/src/locales/en/*.json`, component tests next to new files, `tests/e2e/dashboards.spec.ts`, `tests/e2e/admin.spec.ts`, `tests/e2e/reports.spec.ts`, and adding the new routes to the route lists in `tests/e2e/layout.spec.ts` and `tests/e2e/states.spec.ts`.
**Do not touch:** `apps/api/**`, `apps/worker/**`, `packages/**`, `tests/helpers/layout-audit.ts` (never weaken the audit), `.agent/**`.

## Behaviour
- Landlord `/l`: month picker, KPI cards (billed, collected, outstanding with overdue count, occupancy %), last-6-months billed vs collected chart (tokens only, no raw colours; accessible table fallback), lists (drafts waiting → "Review drafts", pending claims, urgent/old requests). No buildings → first-run onboarding checklist.
- Caretaker `/c`: readings missing (count + link to Readings), pending claims, my assigned requests by priority.
- Tenant `/t`: big due card (total, due date, overdue badge, Pay now, "I paid another way"); nothing due → "All paid" + next bill date; latest notice, open requests, push opt-in card (existing component if present).
- `/l/reports`: building + month → Generate → shows "Rendering…" then Download when the file is ready (poll the file URL endpoint with TanStack Query `refetchInterval` until ready, stop on success/error); lease statement with a date range picker.
- `/a`: search, status, counts, Suspend / Reactivate with a required reason. `/a/health`: job runs table, failed notifications, flagged/stuck intents.
- Money formatted with the existing BDT formatter (৳, poisha → taka). Buttons the role can't use are not shown.

## Must pass
`pnpm typecheck && pnpm lint && pnpm test` and the e2e specs above plus `layout.spec.ts` and `states.spec.ts` on desktop + mobile projects. AC: dashboard figures match the seed's hand-computed totals (assert them in `dashboards.spec.ts` with the arithmetic in a comment); admin cannot see any bill/payment amounts (`admin.spec.ts`).

## When done, reply with
1. Files created/changed. 2. Ambiguities. 3. Anything not finished. Do not commit.

## Lead notes (after the backend landed, commit bf310df)
- `/me` memberships now carry `orgStatus: 'active' | 'suspended'` (packages/shared `userMembershipSchema`). Fix the web test fixtures that no longer typecheck by adding `orgStatus: 'active'`: `src/app/RealtimeProvider.test.tsx`, `src/pages/landlord/MaintenancePage.test.tsx`, `src/pages/landlord/NoticesPage.test.tsx`, `src/pages/tenant/RequestDetailPage.test.tsx` (and any other). Use `orgStatus` to show the suspended page.
- Statement rendering: the worker emits `file:ready` to `user:<id>` when a statement PDF is ready; you may listen for it in addition to polling.
- Routes and shapes: read `packages/shared/src/api/{dashboards,reports,admin}.ts` and the controllers in `apps/api/src/modules/{dashboards,reports,admin}` (read only).
- Seed: if the e2e AC needs fixed seed figures, read `apps/api/prisma/seed*` (read only) and compute the expected totals by hand in a comment; if the seed lacks bills for the dashboard, stop and say what is missing instead of editing the seed.
