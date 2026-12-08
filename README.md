# BasaManager (বাসা ম্যানেজার)

A multi-tenant apartment management web app (installable PWA) for Bangladeshi landlords, their caretakers and
their tenants.

Landlords run buildings, units and leases. Every month the app builds each tenant's bill (rent, fixed charges,
metered electricity, prorated, with late fees), collects payment online through SSLCommerz (sandbox) or by
confirmed cash and bKash claims, issues numbered PDF receipts, tracks maintenance requests live, posts building
notices, stores tenant documents privately, and reports what was billed, collected and still due. Money is
always an integer number of poisha (100 poisha = 1 taka), and the timezone is Asia/Dhaka.

- Staging: <https://staging.basamanager.rhrony05.me>
- Production: <https://basamanager.rhrony05.me>
- Documentation: <https://docs.basamanager.rhrony05.me>

[![CI](https://img.shields.io/github/actions/workflow/status/RHRONY05/BasaManager/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/RHRONY05/BasaManager/actions/workflows/ci.yml)

![BasaManager level 1 architecture](docs/diagrams/architecture/level-1-system.svg)

## Roles

| Role      | Who                          | What they can do                                                           |
| --------- | ---------------------------- | -------------------------------------------------------------------------- |
| Admin     | The platform operator        | Suspend or reactivate an organisation, read job and queue health           |
| Landlord  | Owns one organisation        | Everything inside it: buildings, leases, bills, payments, staff            |
| Caretaker | Staff for assigned buildings | Day-to-day work in those buildings only (see the Authorization page)       |
| Tenant    | Lives in a unit              | Their own lease: bills, payments and claims, receipts, requests, documents |

Membership and role are per organisation, so one email can hold several.

## How it is built

A pnpm monorepo, TypeScript strict everywhere.

| Path              | What it is                                                                  |
| ----------------- | --------------------------------------------------------------------------- |
| `apps/web`        | React, Vite, React Router, TanStack Query, Tailwind v4, shadcn/ui (the PWA) |
| `apps/api`        | Node 22, Express 5, Prisma 7, Zod, Pino (REST and Socket.io)                |
| `apps/worker`     | node-cron jobs, outbox delivery (email, push), Puppeteer PDFs               |
| `apps/docs`       | The VitePress site that publishes `docs/`                                   |
| `packages/shared` | Zod schemas and types shared by web and api                                 |
| `packages/domain` | Pure billing logic (no I/O)                                                 |
| `infra/`          | Docker Compose files, Caddy, Dockerfiles, deploy and backup scripts         |
| `tests/`          | Playwright end-to-end specs, k6 load test, smoke test                       |
| `docs/`           | The learning docs (features, concepts, overview, operations, ADRs)          |
| `.agent/`         | The specification pack and the build log the agents work from               |

Data is PostgreSQL 17 with row-level security by organisation, plus Redis for locks and rate limits. The reasons
for each major choice are in the [Decisions](docs/decisions/index.md) pages.

## Run it locally

Needs Node `>=22.12 <23`, pnpm 12 (`corepack enable pnpm`), Docker, and Git.

```bash
git clone https://github.com/RHRONY05/BasaManager.git
cd BasaManager
pnpm install
cp .env.example .env     # the defaults point at the local Docker containers
pnpm dev                 # starts Postgres, Redis, Mailpit, then api, worker and web
pnpm db:migrate          # in another terminal, the first time
pnpm db:seed             # demo landlord, caretaker and tenants; safe to re-run
```

| Service         | Address                                 |
| --------------- | --------------------------------------- |
| Web app         | `http://localhost:5173`                 |
| API             | `http://localhost:4000`                 |
| Mailpit (mail)  | `http://localhost:8025`                 |
| Docs (optional) | `pnpm --filter @bm/docs dev`, port 5174 |

In development no outside service is called: mail goes to Mailpit and files go to local disk. The seed uses the
password named by `SEED_PASSWORD` in your `.env`.

## Scripts

| Command                      | What it does                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev`                   | Start the dev stack (containers, api, worker, web)                             |
| `pnpm typecheck`             | TypeScript in every package                                                    |
| `pnpm lint`                  | ESLint, Prettier check, design-token lint, bundle size, OpenAPI drift          |
| `pnpm test`, `pnpm test:cov` | Unit tests (Vitest), with coverage thresholds                                  |
| `pnpm test:int`              | Integration tests against a real Postgres and Redis (`infra/compose.test.yml`) |
| `pnpm test:e2e`              | Playwright, desktop 1440x900 and mobile 390x844                                |
| `pnpm test:visual`           | Screenshot comparison (not in the default run)                                 |
| `pnpm test:load`             | k6 load smoke test (aimed at staging)                                          |
| `pnpm test:all`              | Typecheck, lint, unit, integration, e2e, docs check                            |
| `pnpm db:migrate`, `db:seed` | Apply migrations, seed demo data                                               |
| `pnpm db:docs`               | Regenerate the database pages in `docs/database/`                              |
| `pnpm openapi`               | Regenerate `docs/reference/openapi.json` (`openapi:check` verifies it)         |
| `pnpm docs:check`            | Build the docs site and check pages, headings, diagrams, paths and links       |

## Environment variables

Names only; the values live in `.env` (local), `.env.test` (tests) and the GitHub Environments `staging` and
`production` (deployed). Never commit a real value. What each one does, and which combinations the app refuses
to start with, is in [Environment variables](docs/reference/env-vars.md).

- Runtime: `NODE_ENV`, `APP_ENV`, `APP_URL`, `PORT`, `LOG_LEVEL`, `CLOCK_OVERRIDE`
- Database and cache: `DATABASE_URL`, `DATABASE_OWNER_URL`, `DATABASE_WORKER_URL`, `REDIS_URL`
- Auth: `JWT_SECRET`, `JWT_ACCESS_TTL_SECONDS`, `REFRESH_TTL_DAYS`, `COOKIE_SECURE`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`
- Files: `STORAGE_DRIVER`, `STORAGE_LOCAL_DIR`, `STORAGE_URL_SECRET`, `STORAGE_FOLDER`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- Email and push: `SMTP_URL`, `MAIL_FROM`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
- Payments: `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_SANDBOX`, `PAYMENTS_MOCK`
- Monitoring: `SENTRY_DSN_API`, `SENTRY_DSN_WORKER`, `SENTRY_DSN_WEB`, `SENTRY_AUTH_TOKEN`, `SENTRY_RELEASE`
- Backups: `AZURE_BACKUP_ACCOUNT`, `AZURE_BACKUP_SAS`
- Seeding and e2e: `SEED_PASSWORD`, `E2E_PASSWORD`

## Test layers

| Layer       | Tool                              | Proves                                                                      |
| ----------- | --------------------------------- | --------------------------------------------------------------------------- |
| Unit        | Vitest                            | One function or component, including edge cases                             |
| Integration | Vitest + Supertest, real Postgres | A route, the database, RLS and the middleware work together                 |
| End-to-end  | Playwright, desktop and mobile    | A user can do the thing; layout, loading states, a11y (axe), PWA, isolation |
| Load        | k6                                | It stays fast under many users                                              |
| Lighthouse  | Lighthouse (measurement)          | Performance and accessibility targets in `.agent/09-TESTING.md`             |

Details: [Testing strategy](docs/concepts/testing-strategy.md).

## Deploy

Merging to `main` builds images, pushes them to GHCR and deploys **staging** over SSH, runs migrations and a
smoke test, and rolls back automatically if the smoke test fails. A tag `v*` (made once staging is green) deploys
**production** the same way. Runbooks: [Deploy](docs/operations/deploy.md), [Roll back](docs/operations/rollback.md),
[Backup and restore](docs/operations/backup-and-restore.md), [Rotate a secret](docs/operations/rotate-a-secret.md).
The pipeline is explained in [CI/CD pipeline](docs/concepts/ci-cd.md).

## Where the documentation is

The learning docs are published at <https://docs.basamanager.rhrony05.me> and live in `docs/`:

- Start with the [Learning path](docs/learning-path.md): the order to read everything in.
- [Overview](docs/overview/system-context.md), [Features](docs/features/index.md), [Concepts](docs/concepts/index.md), [Operations](docs/operations/index.md), [Decisions](docs/decisions/index.md), [Reference](docs/reference/index.md).
- The specification the agents build from is in [`AGENTS.md`](AGENTS.md) and `.agent/`; the current state is `.agent/PROGRESS.md`.

The docs always describe the code on `main`. A change to behaviour updates its page in the same commit, and
`pnpm docs:check` fails when a page names a path that does not exist.

## License

There is no `LICENSE` file in the repository yet.
