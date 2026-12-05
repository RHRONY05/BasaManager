# Brief V13-web (for: agy gemini-4-hydrogen-high)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/06-UI.md` rows `/l/notices`, caretaker Notices, `/t` Home (latest pinned notice), `/t/notices`, `/l/buildings/:id` tab **Notices**, `/l/leases/:id` tab **Documents**, `/t/lease` (documents view/upload own), and the rule "buttons that aren't allowed are not shown"; `.agent/04-API.md` § Notices, documents, files and § Socket.io (`notice:posted`); `.agent/design/README.md` row 22 and component map (`.notice .pin` → `NoticeCard`); design files `.agent/design/desktop/22-notices.html`, `mobile/22-notices.html`, `desktop|mobile/09-lease-detail.html` (Documents tab); `.agent/09-TESTING.md` rows `notices.spec.ts`, `documents.spec.ts`.
Skills (override + rules): `.claude/skills/frontend-implementation`, `.claude/skills/mobile-layout-qa`, `.claude/skills/ui-states`.
Mirror: V12 maintenance web code (`apps/web/src/lib/api/maintenance.ts`, `RealtimeProvider` room hooks, `PhotoPicker` upload via `POST /files`), `tests/e2e/maintenance.spec.ts`, `capture-v12-screenshots.spec.ts`.

## Goal
Staff post and manage building notices; tenants see them live; landlords and tenants manage lease documents; caretakers never see a Documents tab.

## Contracts (on the branch — use, do not change)
`packages/shared/src/api/notices.ts`, `packages/shared/src/api/documents.ts`, routes per 04. Notice delete is landlord-only (01: caretakers cannot delete anything).

## Scope — files you may create or change
`apps/web/src/lib/api/{notices,documents}.ts`, `lib/api/keys.ts`, `RealtimeProvider.tsx` (invalidate notices on `notice:posted`; join `building:<id>` rooms for the tenant's buildings if not already joined), pages: `pages/landlord/NoticesPage.tsx` (new or existing; list + composer: building, title, body, pin, expiry; edit; delete for landlord), `pages/caretaker/NoticesPage.tsx` (same component, no delete), building detail Notices tab, `pages/tenant/NoticesPage.tsx` (pinned first, `NoticeCard`), tenant Home latest pinned notice, `pages/landlord/LeaseDetailPage.tsx` Documents tab (upload with kind select, view via signed URL, delete with confirm), `pages/tenant/TenantLeasePage.tsx` documents (view/upload own), `components/domain/NoticeCard.tsx`, `DocumentList.tsx` if useful, router/preload, `locales/en/common.json`, `styles/components.css` (tokens only), component tests, `tests/e2e/notices.spec.ts` and `tests/e2e/documents.spec.ts` per 09 (documents: landlord uploads NID → tenant views → caretaker has no Documents tab and the API returns 404 for a document file URL copied from the landlord → landlord deletes → URL no longer works), add new routes to `layout.spec.ts` and `states.spec.ts`, `tests/e2e/capture-v13-screenshots.spec.ts` → `docs/public/screenshots/{notices,documents}/` at 1440 light, 390 light, 390 dark, 360 dark.
**Do not touch:** `apps/api/**`, `apps/worker/**`, `packages/**`, `docs/**` (except screenshots output), `.agent/**`.

## Must pass (the lead runs these)
`pnpm typecheck && pnpm lint && pnpm test`; `pnpm exec playwright test tests/e2e/notices.spec.ts tests/e2e/documents.spec.ts tests/e2e/layout.spec.ts tests/e2e/states.spec.ts` (desktop + mobile), 0 layout violations. Use exact, scoped locators (`exact: true`, `within` a region) so a check can only pass for the element it means.

## When done, reply with
Files changed, ambiguities, anything unfinished. Do not commit.
