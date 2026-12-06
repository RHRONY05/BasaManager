# Brief V15-web (builder: agy gemini-4-hydrogen-high, or a Claude subagent while Hydrogen is out of quota)

Read first: `AGENTS.md`, `.agent/rules/basamanager.md`, `.agent/06-UI.md` (`/l/leases/:id` actions "Give notice", "End lease (opens settlement preview with Rule 7 breakdown → confirm → settlement PDF)"; `/t/lease`; `/account` "delete account (type DELETE + re-auth)"), `.agent/design/README.md`, artboards `.agent/design/{desktop,mobile}/09-lease-detail.html` and `23-account.html`, `.agent/04-API.md` § Leases (notice, settlement-preview, end) and `DELETE /me`, `.agent/07-BILLING.md` § Rule 7 (what the breakdown shows).
Skills (override + rules sections): `.claude/skills/frontend-implementation`, `.claude/skills/mobile-layout-qa`, `.claude/skills/ui-states`.
Mirror: `apps/web/src/pages/landlord/LeaseDetailPage.tsx` and its dialogs (`RecordPaymentDialog.tsx`, `VoidPaymentDialog.tsx`), `apps/web/src/pages/shared/AccountPage.tsx`, `apps/web/src/pages/landlord/ReportsPage.tsx` (202-rendering polling of `GET /files/:id/url`), e2e `tests/e2e/pay-claim.spec.ts`, `tests/e2e/reports.spec.ts` (renders PDFs by calling the worker job with an absolute `STORAGE_LOCAL_DIR`), `tests/helpers/e2e-auth.ts` (`uiSignOut` etc.), `tests/e2e/layout.spec.ts`, `tests/e2e/states.spec.ts`.

## Goal
Landlord can give notice and end a lease with a settlement preview and download the settlement PDF; a tenant can give notice from `/t/lease`; any user can delete their account from `/account`. Matches the design at 1440×900 and 390×844 and passes the layout/states audits.

## Contracts (already on this branch)
`packages/shared/src/api/leases.ts` (notice, settlement preview/end shapes), `packages/shared/src/api/auth.ts` (delete account), routes in `apps/api/src/modules/leases/*` and `apps/api/src/modules/users/*` (read only).

## Behaviour
- `/l/leases/:id`: "Give notice" (date picker, moveOutDate ≥ today) when `active`; "End lease" when `active`|`notice`: dialog with move-out date (+ move-out meter reading for submeter units), live settlement preview (Rule 7 breakdown: prorated last month, dues, deposit held / applied / refunded, amount owed or refund) from `settlement-preview`, confirm → `POST /end` → lease shows ended / ended_with_dues; "Download settlement PDF" (202 rendering → Download). Buttons not allowed are not shown. Errors (409 wrong state, 400 reading) shown inline.
- `/t/lease`: "Give notice" for an active lease (tenant).
- `/account`: "Delete account" section: type DELETE + password → `DELETE /api/me` → signed out to `/` with a confirmation message; 409 LANDLORD_MUST_TRANSFER shows an explanation; 401 wrong password inline.
- Money via the existing BDT formatter; all strings via i18n.

## Scope
Those pages + new dialog components, `apps/web/src/lib/api/**` hooks, locales, component tests, `tests/e2e/move-out.spec.ts`, `tests/e2e/account.spec.ts`, new routes/states added to `tests/e2e/layout.spec.ts` and `tests/e2e/states.spec.ts` (additions only). AC to prove in e2e: (1) end a lease → settlement numbers equal a hand-computed Rule 7 example (comment the arithmetic) → PDF downloads; (2) after a tenant deletes their account, the landlord still sees their payments under "Former user #…" and their NID files are gone (file URL 404).
**Do not touch:** `apps/api/**`, `apps/worker/**`, `packages/**`, `tests/helpers/layout-audit.ts` (never weaken the audit), `.agent/**`, `docs/**`.

## Must pass
`pnpm typecheck`, `pnpm lint` (eslint + prettier --check + tokens + size + openapi:check; run `pnpm format` for prettier), `pnpm test`, and `pnpm test:e2e tests/e2e/move-out.spec.ts tests/e2e/account.spec.ts` plus the new layout/states blocks, desktop + mobile.
