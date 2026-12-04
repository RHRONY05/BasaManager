# Brief V12-web (for: agy gemini-4-hydrogen-high)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/06-UI.md` rows `/l/maintenance`, `/c` Today (assigned requests), `/t` Home (open requests), `/t/requests` · `/t/requests/new` · `/t/requests/:id`, `/l/leases/:id` tab **Requests**; `.agent/04-API.md` § Maintenance and § Socket.io events; `.agent/design/README.md` rows 14, 20, 21 and the component map (`.board .board__col .req-card` → `MaintenanceBoard`, `RequestCard`; `StatusBadge` for request statuses); design files `.agent/design/desktop/14-maintenance.html`, `mobile/14-maintenance.html`, `mobile/14b-maintenance-detail.html`, `desktop|mobile/20-request-new.html`, `desktop|mobile/21-request-detail.html`; `.agent/09-TESTING.md` row `maintenance.spec.ts`.
Skills (read override + rules): `.claude/skills/frontend-implementation`, `.claude/skills/mobile-layout-qa`, `.claude/skills/ui-states`.
Mirror existing code: `apps/web/src/lib/api/notifications.ts` and `payments`-related hooks (query keys in `lib/api/keys.ts`), `apps/web/src/lib/socket.ts` (realtime + `room:join`), `apps/web/src/pages/landlord/PaymentsPage.tsx` (tabs, dialogs, four states), the tenant claim flow (`ClaimPaymentDialog.tsx`) for photo upload via `POST /files` with `kind`, `tests/e2e/notifications.spec.ts` and `tests/e2e/layout.spec.ts` / `states.spec.ts`.

## Goal
Landlords and caretakers run requests on a live board; tenants create requests with photos and follow them live, exactly as designed.

## Contracts (already on the branch — use, do not change)
`packages/shared/src/api/maintenance.ts` (types + schemas; the detail response has `allowedActions`, show only those buttons — never disabled ones), the API in 04 § Maintenance. The backend is being built in parallel; code against the contract.

## Scope — files you may create or change
- `apps/web/src/lib/api/maintenance.ts` (new; queries + mutations; on `maintenance:updated` socket event invalidate the request detail and lists), `apps/web/src/lib/api/keys.ts`
- `apps/web/src/pages/landlord/MaintenancePage.tsx` (replace placeholder: desktop board by status columns, mobile list; filters building/priority/assignee; card shows age; detail drawer with timeline, photos (thumbnails via `GET /files/:id/url?variant=thumb`), assign (caretakers of that building), status buttons from `allowedActions`, comment box; join `request:<id>` room while the drawer is open, `building:<id>` for the board's building filter)
- caretaker routes reuse it (role-limited actions come from `allowedActions`); `apps/web/src/pages/caretaker/TodayPage.tsx` "my assigned requests by priority" block
- `apps/web/src/pages/tenant/RequestsPage.tsx` (list) + new `RequestNewPage.tsx` (category grid, priority, title, description, up to 3 photos with previews; focused-flow shell with sticky `.action-bar`, no bottom nav) + `RequestDetailPage.tsx` (live timeline, comment, Close / Reopen only when allowed)
- tenant Home "open requests" block, lease detail **Requests** tab
- `apps/web/src/app/router.tsx`, `apps/web/src/lib/router/preload.ts`, `apps/web/src/locales/en/common.json` (every string via `t()`; add `en-XA` handling as existing keys do)
- `apps/web/src/components/**` only for `MaintenanceBoard`, `RequestCard`, `PhotoPicker` if not present; `apps/web/src/styles/components.css` only with tokens
- component tests next to new pages (`*.test.tsx`) like `NotificationsPage.test.tsx`
- `tests/e2e/maintenance.spec.ts` (new: tenant creates with photos → caretaker assigns/progresses → tenant sees live updates in a **second browser context without reload** → resolves → tenant closes; an invalid transition via API returns 409 and its button is not rendered), add the new routes to `tests/e2e/layout.spec.ts` and `tests/e2e/states.spec.ts`; screenshots spec like `tests/e2e/capture-v11-screenshots.spec.ts` saving to `docs/public/screenshots/maintenance/` at 1440 light, 390 light, 390 dark, 360 dark for board/list, drawer, new request, request detail.
**Do not touch:** `apps/api/**`, `apps/worker/**`, `packages/**`, `.agent/**`, infra, CI.

## Must pass (the lead runs these and sends you failures)
- `pnpm typecheck && pnpm lint` (ESLint, Prettier, token lint 0, size budgets) `&& pnpm test`
- `pnpm test:e2e -- maintenance.spec.ts layout.spec.ts states.spec.ts` (desktop + mobile projects), 0 layout violations at 320–768 with stress content + `en-XA`.

## Do not
- Design anything not in `design/`; hard-code English; add dependencies; await loader data (ui-states); use raw colours.

## When done, reply with
1. Files created/changed. 2. Ambiguities in docs/design. 3. Anything not finished. Do not commit.
