# 09 — Testing and performance

All layers must be green before a PR merges (CI enforces it). Each task names the specs it adds.

| Layer | Tool | Command | Covers |
|---|---|---|---|
| Unit | Vitest | `pnpm test` | `packages/domain` (billing, allocation, settlement, maintenance state machine), `packages/shared` schemas, pure helpers in api/web (money, dates, permissions), React components with logic (Testing Library) |
| Integration | Vitest + Supertest, real Postgres + Redis + Mailpit, local storage driver (`infra/compose.test.yml` / CI services) | `pnpm test:int` | Every route in `04-API.md`: happy path, validation, 401/403/404, conflicts, concurrency; RLS; jobs; outbox; SSLCommerz flow with mocked gateway |
| E2E | Playwright (`desktop` 1440×900, `mobile` 390×844 `isMobile`), axe | `pnpm test:e2e` | Real browser flows per role against the full local stack |
| Load | k6 | `pnpm test:load` (V16 + manual) | Smoke load on staging |
| Lighthouse | `performance-audit` skill / chrome-devtools `lighthouse_audit` | — | Targets below, recorded in PROGRESS.md |
| Docs | VitePress build + link and path checker | `pnpm docs:check` | `10-LEARNING.md` acceptance checks |

Coverage thresholds (CI fails below): `packages/domain` **95%** lines and branches; `apps/api` **80%** lines;
`apps/web` no global threshold (logic-heavy hooks/components are unit-tested).

## Test data, users and isolation
- **Fresh test DB per run:** `apps/api/test/global-setup.ts` connects as the owner (`DATABASE_OWNER_URL`, whose
  database is only used for CREATE/DROP DATABASE), creates `<base>_<yyyymmddhhmmss>_<random>` where `<base>` is
  `TEST_DB_NAME`, else `scripts/ports.mjs` TEST_DB_NAME (`basamanager_test_<task>` in a worktree), else the
  URL's database (`basamanager_test`); applies the real migrations with `prisma migrate deploy`; points
  `DATABASE_URL` (bm_app), `DATABASE_OWNER_URL` and `DATABASE_WORKER_URL` at it for the test workers; and drops
  **only that database** in teardown (`drop database … with (force)`). Tests connect as `bm_app`, so RLS is
  exercised exactly like prod. **Never** `prisma db push`, and never `prisma migrate reset` (Prisma refuses it
  for AI agents without a human's consent; nobody bypasses that guard). A crashed run can leave its database
  behind; the test Postgres keeps data in RAM, so `compose down` clears it.
- Factories in `tests/helpers/factories.ts` (`makeOrg`, `makeBuilding`, `makeLease`, `makeBill`, …) create data
  through services where possible. Each integration file truncates org-owned tables in `beforeEach`.
- `tests/helpers/auth.ts`: `loginAs(role, org)` returns a Supertest agent with cookies + CSRF.
- E2E seed: `pnpm e2e:seed` creates two orgs (A and B) with users `landlord.a@e2e.test`, `caretaker.a@e2e.test`,
  `tenant.a1@e2e.test`, `tenant.a2@e2e.test`, `landlord.b@e2e.test`, `admin@e2e.test`, password from
  `E2E_PASSWORD` (`.env.test`). Playwright setup project logs each role in once and saves storage state. (Added in V5 with auth; decided 2026-11-08.)
- **Clock:** all code reads time via `clock.now()`. Tests set `CLOCK_OVERRIDE` (api/worker) or call
  `clock.set()`; e2e sets it through `POST /api/test/clock` (route exists only when `APP_ENV=test`).
- **Mocks:** SSLCommerz via `msw` (init, validation, transaction query; scenarios: valid, invalid, amount
  mismatch, timeout); email captured by Mailpit (tests read its API to get verify/reset/invite links);
  web push via an injected sender that records calls; files = the `local` storage driver (temp dir per run); the Cloudinary driver has unit tests with the SDK mocked (public ids, `type: authenticated`, expiry passed, destroy called with `invalidate`). `PAYMENTS_MOCK=true` makes the web
  "Continue to SSLCommerz" go to a local mock gateway page that posts back like the real one.
- `env.ts` refuses `PAYMENTS_MOCK=true`, `CLOCK_OVERRIDE` or test routes when `APP_ENV` is staging/prod.

## Integration tests (minimum, beyond each route's happy path)
- **RLS:** `rls.int.test.ts` (every org table has RLS + force + policy; every org → org FK is composite on
  `org_id`); for each module, landlord B reading/updating org A ids → 404; a raw query with org A context can't
  see org B rows; an org A row pointing at an org B row fails with 23503.
- **Roles:** caretaker can't see documents nor their `files` rows (API 404 and SQL returns 0 rows), can't act on unassigned
  buildings, can't issue/void/waive; tenant can't read another tenant's bill/lease/request in the same org.
- **Auth:** signup → verify → login; wrong password ×5 → locked; refresh rotation; reusing an old refresh
  token revokes the family and the new one stops working; reset password revokes other sessions; invite
  single-use, expired, wrong email; Google callback with mocked token: link existing verified email, refuse
  unverified email linking, invite acceptance; CSRF missing/wrong → 403; logout-all disconnects sockets.
  V16 hardening: a locked account answers exactly like a wrong password and the lock mails the owner once;
  change-password shares the lockout; 257-char passwords → 400 on every route; 3 mails per address per hour
  with a silent skip (`security-v16.int.test.ts`); unverified landlord → 403 `EMAIL_NOT_VERIFIED` on the four
  create/invite routes, 51st staff invite in a day → 429 (`email-verified.int.test.ts`).
- **Billing:** generation idempotent (run twice, and two concurrent runs → one bill); proration on lease start;
  reading validation; issue applies credit; late fee once (job run twice); waive; adjustment on issued bill.
- **Payments:** concurrent confirm of two claims on one lease allocates correctly (no lost update);
  duplicate TrxID → 409; void after credit was used; receipt numbers gapless under 20 concurrent payments
  across one org; rollback when the receipt insert fails (nothing saved). Proof file of someone else, or already
  linked to a payment (also two parallel records) → 409, no payment (`proof-reuse.int.test.ts`).
- **SSLCommerz:** IPN valid → paid once; same IPN twice → one payment; amount mismatch → `flagged`, no
  payment; browser success return without IPN → nothing paid; re-check job confirms a missed IPN.
- **Goal 5 bug hunt (`apps/api/test/move-out/goal5-*.int.test.ts`):** a `notice` lease is billed, prorated, metered
  (prev = move-in reading, its draft updated and issuable), late-fee'd and reminded like an `active` one (#52); end /
  settlement-preview → 409 while a claim is pending or an intent `initiated`, confirm / record on an `ended` lease → 409,
  `ended_with_dues` takes at most its open dues, an IPN after move-out records nothing, flags the intent and writes one
  `payment.flagged` row (#53, `goal5-ipn-flagged`); adjustments, late-fee waivers and voids that clear the dues flip
  `ended_with_dues` → `ended` (#54); `overdue` and a cancelled pending lease's `end_date` use the Dhaka date (#56).
  Unit: `sw.test.ts` (activate prunes precache entries not in the manifest, #57), `sentry.test.ts` (bounded early queue,
  replay on ready, nothing with no DSN), `deliverOutbox.test.ts` (`payment.flagged` → landlord only).
- **Outbox:** event row written in the same tx (rollback → no row); retry with backoff; failed after 5;
  respects preferences; 410 push response deletes the subscription.
- **Files:** 6 MB → 413; `.exe` renamed to `.jpg` → 415; a 16000×16000 PNG (decompression bomb) → 415 (unit); signed URL only for permitted users and rejected after expiry or with a tampered signature; EXIF/GPS removed from stored images; delete
  removes the object.
- **Deletion:** account deletion anonymises and keeps financial rows; landlord blocked.
- **Grants:** `bm_app` cannot insert, delete or update any notification column except `read_at`/`updated_at`
  (`notifications/grants.int.test.ts`, `tenant-isolation.int.test.ts`); staging/prod env refuses missing or dev
  `JWT_SECRET`/`STORAGE_URL_SECRET` (`env.test.ts`).
- **Delete account lockout (V16):** `DELETE /me` shares the login lockout and the `authSensitive` limit; the
  lock alert is skipped when the address used its mail budget (`account/delete-account-lockout.int.test.ts`).

## E2E specs
| Spec | Flow (both projects unless noted) |
|---|---|
| `auth.spec.ts` | signup (email from Mailpit) → verify → onboarding; logout; login errors; forgot/reset |
| `onboarding.spec.ts` | landlord adds building, units with charges, billing settings; map pin (desktop) |
| `tenant-invite.spec.ts` | landlord creates lease → refusal of second lease on same unit (409) → tenant accepts invite → sees lease → landlord records deposit |
| `billing.spec.ts` | clock to bill day → drafts → caretaker enters readings → landlord issues → tenant sees explained bill |
| `pay-online.spec.ts` | tenant pays with mock gateway → result page → paid + receipt download; failed/cancel paths |
| `pay-claim.spec.ts` | tenant submits bKash claim with photo → caretaker confirms (live update on tenant home) / rejects with reason |
| `late-fee.spec.ts` | clock past due+grace → late fee line → landlord waives |
| `maintenance.spec.ts` | tenant creates with photos → caretaker assigns/progresses → tenant sees live updates in a second browser context → resolves → tenant closes |
| `notices.spec.ts` | notice posted → tenant bell updates live → notice on home |
| `documents.spec.ts` | landlord uploads NID → tenant views → caretaker has no Documents tab → delete |
| `move-out.spec.ts` | give notice → end lease → settlement figures → PDF |
| `account.spec.ts` | preferences, sessions revoke, delete account (tenant) |
| `admin.spec.ts` (desktop) | suspend org → landlord sees suspended screen → reactivate |
| `isolation.spec.ts` | `settle()` waits for the page h1 (or an alert) and, on list pages, a row/card/empty state before it checks that no skeleton is left; landlord B pastes org A URLs (building, lease, bill, tenant, request; API: units, documents, receipt, file URL, notice/document delete) → error surface, 404, no secret strings; tenant of lease A pastes lease B URLs and caretaker of building 1 pastes building 2 URLs (same org) → same. Both projects |
| `pwa.spec.ts` (desktop chromium) | manifest valid (name, start_url, standalone, theme colour, real PNG icons 192/512 + maskable), SW registers and controls the page, offline banner appears/disappears (`context.setOffline`) and the shell still opens offline |
| `layout.spec.ts` | `auditLayout()` from `mobile-layout-qa` on every route per role at 320/360/390/414/768 + 1440, light/dark, stress org + `en-XA`: zero violations. Routes come from `ROUTE_PATHS` (`preload.ts`); each UI task adds its page there |
| `states.spec.ts` | The six checks in `ui-states` (slow API, slow chunks, cached back nav, errors, mutation pending, filters) for each role's navigation. Routes come from `ROUTE_PATHS` (`preload.ts`); each UI task adds its page there |
| `a11y.spec.ts` | axe (`@axe-core/playwright`, all rules, no exclusions) on every main page per role (public/auth, landlord, caretaker, tenant, admin), light and dark, both projects: zero serious/critical. Moderate/minor findings are logged, not failed |
| `visual.spec.ts` (`@visual`) | `toHaveScreenshot` of the main screens per role at 1440×900 and 390×844 (clock fixed, times/emails/ids masked). Baselines are per platform (`*-linux.png` are the committed ones; a Windows run writes `*-win32.png`); the spec is excluded from the default run like `@capture` and runs with `pnpm test:visual` (`--update-snapshots` to refresh). Committed baselines are `*-linux.png`, made in the Playwright Docker image (see "Visual baselines (Linux)" below); not in the default CI run |

## Visual baselines (Linux)
Baselines are named per platform (`snapshotPathTemplate` in `playwright.config.ts`). Make or refresh the Linux ones from any OS with the
stack (Postgres, Redis, Mailpit, api, web) running locally as for `pnpm test:e2e`:
```
docker run -d --name pwserver --ipc=host -p 3100:3100 mcr.microsoft.com/playwright:v<@playwright/test version>-noble   sh -c "npx -y playwright@<version> run-server --port 3100 --host 0.0.0.0"
PW_REMOTE_WS=ws://localhost:3100/ VISUAL_PLATFORM=linux pnpm test:visual -- --update-snapshots   # PowerShell: $env:PW_REMOTE_WS=...
docker rm -f pwserver
```
The browser runs in the container; tests and servers stay local (`exposeNetwork: '<loopback>'`). Re-run without `--update-snapshots` to confirm
a zero diff. `@visual` is not part of the default CI run until one CI run on a real runner shows a zero diff against these files.

## Speed checks in CI
- **Query count:** `tests/helpers/queryCounter.ts` counts the SQL statements Prisma sends (Prisma `$on('query')`
  via `createPrisma(url, { onQuery: counter.onQuery })`; `counter.measure(fn)` → `{ result, count, statements }`;
  BEGIN/COMMIT and the `$tx` `set_config` statement are not counted unless `{ countAll: true }`); every
  list endpoint has a test asserting a fixed count for 5 vs 50 items (no N+1). Integration runs log any request > 200 ms.
- **Bundle size:** `size-limit` (dev dep) in `lint`: initial JS ≤ 200 KB brotli (size-limit default), each route chunk ≤ 100 KB brotli (size-limit default).
  `apps/web/scripts/check-chunks.mjs` (after `size-limit` in `lint`) checks every non-entry chunk ≤ 100 KB gzip, except
  the **deferred Sentry SDK chunk `sentry-*.js` (≤ 200 KB gzip)**: `vite.config.ts` names it with `manualChunks`, it is
  fetched only after first paint and only when the public config has a DSN, so it is never on a route's critical path.
  The check fails if the SDK (`sentry.javascript`) shows up in any chunk not named `sentry-*`.

## Static checks in `lint`
- **i18n keys** (`scripts/check-i18n-keys.mjs`, #55): every literal `t('a.b')` / `i18nKey="a.b"` in `apps/web/src`
  without an inline default must exist in `locales/en/common.json` (plural `_one`/`_other` count), otherwise i18next
  would show the raw key. Calls with a default (`t('k', 'Text')`) are listed by `--strict` (not part of `lint`).
- **data-writes** (`scripts/check-data-writes.mjs`, PR #51 follow-up): a `<button>` whose `onClick` runs a mutation
  (`.mutate(` / `.mutateAsync(`, inline or in a handler declared in the same file) must have `data-writes` or
  `type="submit"`, so `OfflineWriteLock` disables it offline. A read-only form opts out with `data-reads` (on the form or
  its submit button). `OfflineWriteLock.test.tsx` covers the lock: original state recorded
  (`data-offline-locked="was-enabled"`), a button the app re-enables while offline is locked again (attribute observer),
  `data-reads` is left alone.

## Load (k6, against staging, V16)
50 virtual users for 5 min mixing tenant home, bill detail, landlord dashboard, list pages; 5 rps payment-claim
submissions. Targets: p95 < 400 ms for reads, < 800 ms for writes, 0 errors, VM memory < 85%.

## Lighthouse targets
Pages: `/` (landing), `/login`, tenant `/t`, tenant `/t/bills/:id`, landlord `/l`, `/l/billing`. Logged in first
for app pages. Local production build in V16, then **prod** in V17.

| Metric | Mobile | Desktop |
|---|---|---|
| Performance | ≥ 90 | ≥ 95 |
| Accessibility | 100 (≥ 95 only with a written reason) | 100 |
| Best Practices | ≥ 95 | ≥ 95 |
| SEO (landing only) | ≥ 95 | ≥ 95 |
| LCP | < 2.5 s | < 1.5 s |
| CLS | < 0.05 | < 0.05 |
| TBT | < 200 ms | < 100 ms |

## Scripts (root `package.json`)
`typecheck`, `lint` (eslint + prettier check + token lint), `test`, `test:cov` (= `vitest run --coverage`; what CI runs, enforces the coverage thresholds), `test:int`, `test:e2e`, `test:visual`, `test:load`,
`docs:check`, `test:all` (= typecheck + lint + test + test:int + test:e2e + docs:check), `db:migrate`,
`db:seed`, `e2e:seed`, `db:docs` / `db:docs:check` / `db:lint` (db-docs skill; scratch DB from the migrations on the test Postgres), `dev` (all apps + `compose.dev.yml`).

## CI (`.github/workflows/ci.yml`, on PR and push)
Jobs in parallel where possible: `lint+typecheck` → `unit` → `integration` (services: postgres:17, redis:7,
mailpit) → `e2e` (full stack via `compose.test.yml`, Playwright both projects, upload report +
traces on failure) · `docs` · `security` (pnpm audit --prod high, gitleaks, CodeQL) · `build-images`
(V3, on `main` only; not in `ci.yml` yet). Actual job names: `lint-typecheck`, `unit`, `integration`, `e2e-shard` (matrix `1/3`, `2/3`, `3/3`: `pnpm test:e2e --shard=<n>/3`, each shard both Playwright projects, blob reports), `e2e` (aggregating job, `needs: e2e-shard`, passes only when every shard passed; it is the required status check, so its name never changes with the shard count), `docs`, `security`. `integration` uses service containers (postgres:17, mailpit) plus a `docker run` Redis with the test password and runs `infra/postgres/init/01-roles.sql` with `psql`; each `e2e-shard` starts `infra/compose.test.yml`. Cache pnpm store and Playwright browsers. Flaky tests are fixed, never retried away
(Playwright `retries: 0` locally, `1` in CI with flake report; a flaky test opens a debugger task).
