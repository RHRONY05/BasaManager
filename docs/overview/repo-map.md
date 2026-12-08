# Repo map

Every top-level folder, every app and package, and what the key folders inside them are for. Checked against
the repository on 2026-12-08 (after V16). For how the pieces run together see [Architecture](/overview/architecture); for
how one request travels see [Request lifecycle](/overview/request-lifecycle).

## The shape in one view

```
BasaManager/
├── apps/
│   ├── api/        Express 5 API: the only thing that answers browser requests and talks to Postgres for them
│   ├── worker/     background process: 11 cron jobs, outbox delivery, PDFs
│   ├── web/        React + Vite PWA (what users see)
│   └── docs/       the VitePress project that builds the Markdown in ../../docs
├── packages/
│   ├── shared/     Zod schemas, types, error codes, money format, Socket.io room names (web + api + worker)
│   └── domain/     pure business logic: billing, allocation, settlement, maintenance state machine
├── docs/           the learning docs (Markdown, SVG diagrams, ADRs, runbooks, generated database docs)
├── infra/          Docker Compose files, Dockerfiles, Caddy, Postgres roles, deploy/backup scripts, Azure and Cloudflare scripts
├── scripts/        small Node scripts the root package.json calls (lint checks, OpenAPI, docs check)
├── tests/          Playwright end-to-end specs, helpers, fixtures, k6 load test, deploy smoke test
├── .github/        CI, deploy and weekly workflows, the pull request template
├── .agent/         the planning pack: product, architecture, database, API, billing rules, progress, briefs, design
├── .claude/        the agent team: subagents, slash commands, skills
└── .learn/         the codebase-tutor workspace (learning path and notes)
```

There is no top-level `operations/` folder: the runbooks live in `docs/operations/`.

## `apps/api`

The HTTP API and the Socket.io server. Modules go `routes → controller → service → Prisma`.

| Path                                      | What it is                                                                                                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/server.ts`                  | Entry point: load env, verify DB and Redis before opening a port, attach realtime, listen, shut down gracefully                                                                     |
| `apps/api/src/app.ts`                     | `createApp(deps)`: the middleware chain and every route mounted under `/api`                                                                                                        |
| `apps/api/src/config/`                    | `env.ts` (Zod config), `db.ts` (Prisma and the tenant `$tx` extension), `redis.ts`, `mailer.ts`, `sentry.ts`, `storage/`                                                            |
| `apps/api/src/config/storage/`            | The file storage interface with the Cloudinary and local disk drivers                                                                                                               |
| `apps/api/src/middleware/`                | `requestId`, `logger`, `csrf`, `auth` (access token and session), `org` (membership), `rateLimit`, `validate`, `errorHandler`                                                       |
| `apps/api/src/modules/`                   | One folder per feature: admin, auth, billing, buildings, dashboards, documents, files, health, invites, leases, maintenance, notices, notifications, orgs, payments, reports, users |
| `apps/api/src/realtime/`                  | `io.ts` (handshake auth, rooms) and `emit.ts` (emit and evict helpers)                                                                                                              |
| `apps/api/src/lib/`                       | `ApiError`, `clock`, `cookies`, `tokens`, `passwords`, `logger`, `ids`, `slug`, `mailLimiter`                                                                                       |
| `apps/api/src/emails/`                    | Email templates used by the API                                                                                                                                                     |
| `apps/api/src/generated/prisma/`          | The Prisma client. Generated, git-ignored, never edited                                                                                                                             |
| `apps/api/prisma/schema.prisma`           | The database schema                                                                                                                                                                 |
| `apps/api/prisma/migrations/`             | Hand-written SQL migrations: roles, tables, RLS, constraints and grants, and later fixes                                                                                            |
| `apps/api/prisma/seed.ts`, `seed-repo.ts` | The additive, idempotent demo seed                                                                                                                                                  |
| `apps/api/test/`                          | Integration tests (`*.int.test.ts`) grouped by feature, with `global-setup.ts` and `helpers/`                                                                                       |

## `apps/worker`

A separate Node process for work that must not block requests.

| Path                       | What it is                                                                                                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/worker/src/index.ts` | Boot and graceful shutdown (connects with the worker database role)                                                                                                                                                          |
| `apps/worker/src/boot.ts`  | `startWorker`: pings Redis, schedules each job with `node-cron` in `Asia/Dhaka`                                                                                                                                              |
| `apps/worker/src/jobs/`    | The jobs and their registry (`index.ts`): activate leases, generate bills, late fees, reminders, render receipts and statements, monthly statements, recheck payment intents, auto-close requests, deliver outbox, retention |
| `apps/worker/src/lib/`     | `jobLock.ts` (Redis lock) and `socketEmitter.ts` (Redis emitter for live events)                                                                                                                                             |
| `apps/worker/src/pdf/`     | Puppeteer service, launch options and the receipt, statement and settlement HTML templates                                                                                                                                   |
| `apps/worker/src/emails/`  | React Email templates for notification emails                                                                                                                                                                                |

## `apps/web`

The React app. Desktop-first for landlords and caretakers, mobile-first for tenants.

| Path                                | What it is                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `apps/web/src/main.tsx`             | Mounts React: providers then the router                                                                                  |
| `apps/web/src/app/`                 | `router.tsx` (lazy routes per role), `providers.tsx`, `RealtimeProvider.tsx`, `layouts/`, `auth/`                        |
| `apps/web/src/pages/`               | One folder per role: `auth/`, `landlord/`, `caretaker/`, `tenant/`, `admin/`, `shared/`                                  |
| `apps/web/src/components/`          | `ui/` (skeletons, states, offline banner and lock), `domain/` (maintenance board, settlement, notices), `illustrations/` |
| `apps/web/src/lib/api/`             | The only place that calls the API: `client.ts`, `queryClient.ts`, one file per feature                                   |
| `apps/web/src/lib/`                 | `socket.ts`, `push.ts`, `i18n.ts`, `format.ts`, `dates.ts`, `sentry.ts`, `router/` (prefetching links)                   |
| `apps/web/src/sw.ts`                | The service worker: precache, offline shell, push and notification click                                                 |
| `apps/web/src/locales/en/`          | Every user-facing string                                                                                                 |
| `apps/web/src/styles/`              | `tokens.css` (design tokens), `globals.css`, `components.css`                                                            |
| `apps/web/public/`                  | PWA icons and `robots.txt`                                                                                               |
| `apps/web/vite.config.ts`           | Vite and the PWA plugin config; proxies `/api` and `/socket.io` to the API in dev                                        |
| `apps/web/scripts/check-chunks.mjs` | Bundle budget check                                                                                                      |

## `apps/docs`

The VitePress project. `apps/docs/.vitepress/config.ts` holds the sidebar and points `srcDir` at the Markdown in `docs/`.
The project root has to be this package because that is where `vitepress` is installed.

## Packages

| Path                   | What it is                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/` | `errors.ts`, `enums.ts`, `money.ts`, `ids.ts`, `clock.ts`, `notifications.ts`, `maintenance.ts`, `realtime/` (room names) and `api/` (one Zod schema file per feature) |
| `packages/domain/src/` | `billing/` (proration, electricity, late fee, allocation, void, settlement, move-out) and `maintenance/` (state machine)                                               |

`shared` is imported by `web`, `api` and `worker`, so the contract between browser and server is one file per shape.
`domain` has no I/O at all, which is why it can demand 95% coverage. See [ADR-001](/decisions/ADR-001-monorepo).

## `infra/`

| Path                                | What it is                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `infra/compose.dev.yml`             | Dev Postgres, Redis and Mailpit                                                                             |
| `infra/compose.test.yml`            | The same services for tests, on other ports                                                                 |
| `infra/compose.server.yml`          | One environment (staging or prod) on the VM: api, worker, web, Postgres, Redis, migrate                     |
| `infra/compose.edge.yml`            | The shared edge: Caddy and the docs site                                                                    |
| `infra/docker/`                     | Dockerfiles for api, worker, web and docs, plus the static Caddyfile                                        |
| `infra/caddy/Caddyfile`             | Reverse proxy, TLS, security headers, real client IP                                                        |
| `infra/postgres/`                   | `init/01-roles.sql` (login roles for dev and test) and `server-roles.sql`                                   |
| `infra/scripts/`                    | `deploy.sh`, `rollback.sh`, `backup.sh`, `restore.sh`, secrets and env rendering, the worker PDF smoke test |
| `infra/azure/`, `infra/cloudflare/` | Scripts that create the VM, the backup storage and the DNS records                                          |
| `infra/server/bootstrap.sh`         | First-time setup of the VM                                                                                  |

## Runbooks and generated docs (inside `docs/`)

| Path               | What it is                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `docs/features/`   | One page per feature, all 15 template headings                                              |
| `docs/concepts/`   | One page per concept (RLS, outbox, Web Push, and others)                                    |
| `docs/decisions/`  | Architecture decision records, ADR-001 to ADR-014                                           |
| `docs/operations/` | Runbooks: deploy, rollback, backup and restore, load test, rotate a secret, incidents, logs |
| `docs/reference/`  | Env vars, error codes and the generated `openapi.json`                                      |
| `docs/database/`   | Generated from the live database by `pnpm db:docs`                                          |
| `docs/diagrams/`   | The SVG diagrams, one folder per feature                                                    |

## `scripts/`

| Path                            | What it is                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `scripts/lint-tokens.mjs`       | Fails if the web app uses a raw colour or pixel size instead of a design token    |
| `scripts/check-i18n-keys.mjs`   | Fails if a translation key used in code is missing                                |
| `scripts/check-data-writes.mjs` | Checks that data-changing buttons are marked so the offline lock can disable them |
| `scripts/openapi.mjs`           | Generates or checks `docs/reference/openapi.json`                                 |
| `scripts/db-docs.mjs`           | Database docs and lint behind `pnpm db:docs`                                      |
| `scripts/docs-check.mjs`        | The docs acceptance check behind `pnpm docs:check`                                |
| `scripts/test-visual.mjs`       | Runs the visual screenshot suite                                                  |
| `scripts/ports.mjs`             | Prints per-task port numbers so parallel worktrees do not collide                 |

## `tests/` and test config

| Path                                         | What it is                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `tests/e2e/`                                 | Playwright specs: auth, billing, payments, move-out, isolation, a11y, pwa, layout, states, visual and more |
| `tests/helpers/`, `tests/fixtures/stress.ts` | Layout audit, e2e sign-in and lease helpers, stress content                                                |
| `tests/load/`                                | k6 load test and runner scripts                                                                            |
| `tests/smoke.ts`                             | The post-deploy smoke test                                                                                 |
| `playwright.config.ts`                       | Two projects: `desktop` (1440×900) and `mobile` (390×844)                                                  |
| `vitest.config.ts`, `vitest.int.config.ts`   | Unit config with coverage thresholds, and the integration config                                           |
| `eslint.config.js`, `.prettierrc.json`       | Lint and format rules                                                                                      |
| `tsconfig.base.json`, `pnpm-workspace.yaml`  | Strict TypeScript settings; the workspace is `apps/*` and `packages/*`                                     |
| `.github/workflows/`                         | `ci.yml` (pull requests), `deploy.yml` (staging on main, prod on a `v*` tag), `weekly.yml`                 |
| `.env.example`, `.env.test.example`          | Names and safe values of every environment variable                                                        |

## `.agent/`, `.claude/`, `.learn/`

| Path                                                      | What it is                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `.agent/01-PRODUCT.md` to `.agent/11-AGENT-TEAM.md`       | The spec pack: product, architecture, database, API, UI, billing, tasks, testing, learning, team |
| `.agent/PROGRESS.md`, `.agent/METRICS.md`                 | Project state, and the experiment log                                                            |
| `.agent/briefs/`, `.agent/design/`                        | Task briefs and the visual design                                                                |
| `.agent/rules/`, `.agent/workflows/`                      | Always-on rules and the task workflows                                                           |
| `.claude/agents/`, `.claude/commands/`, `.claude/skills/` | The subagents, slash commands and skills                                                         |
| `.learn/`                                                 | The tutor workspace: learning path, repo map, data map                                           |

## The commands you will use

Defined in the root `package.json`:

| Command           | What it does                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `pnpm dev`        | Starts Postgres, Redis and Mailpit in Docker, then api, worker and web together            |
| `pnpm typecheck`  | TypeScript in every package                                                                |
| `pnpm lint`       | ESLint, Prettier check, token, i18n and data-writes checks, bundle size, OpenAPI freshness |
| `pnpm test`       | Unit tests (Vitest); `pnpm test:cov` adds coverage                                         |
| `pnpm test:int`   | Integration tests against the real test Postgres and Redis                                 |
| `pnpm test:e2e`   | Playwright, desktop and mobile                                                             |
| `pnpm docs:check` | Builds this site and checks it (headings, diagrams, paths, dead links)                     |
| `pnpm test:all`   | The main checks in order                                                                   |
