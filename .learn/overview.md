# BasaManager: Overview

> Scanned 2026-12-08 at commit `08ca679`

**Student (assumed, not asked):** Rony, the owner. A junior full-stack developer who knows React and Node
basics. This was assumed because the setup ran without a chat; correct it any time by editing
[profile.md](profile.md).

## What it does

BasaManager is a multi-tenant apartment management web app (a PWA) for Bangladeshi landlords, their
caretakers and their tenants. Each month it builds every tenant's bill (rent, fixed charges, metered
electricity, proration, late fees), collects payment online (SSLCommerz sandbox) or by confirmed cash/bKash
claims, issues PDF receipts, tracks maintenance requests live, posts notices, stores tenant documents
privately, and reports what was billed, collected and still due.

## The whole system

![System overview](../docs/diagrams/architecture/level-1-system.svg)

This reuses the project's own level 1 diagram (checked against the code in V17) instead of drawing a second one.
The boxes: the React PWA (`apps/web`), the Express API (`apps/api`), the background worker (`apps/worker`),
PostgreSQL 17 (row-level security per organisation), Redis (rate limits, job locks, Socket.io adapter), and
outside services (SSLCommerz, Resend SMTP, Cloudinary, Web Push services, Sentry).

## The tech stack

| Tool                                                              | Its job here                                            | Part of the app                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------- |
| TypeScript (strict), pnpm workspaces                              | One language and one repo for everything                | all                                                   |
| React, Vite, React Router, TanStack Query, Tailwind v4, shadcn/ui | The screens, data fetching and cache                    | `apps/web`                                            |
| Express 5, Zod, Pino                                              | HTTP API, validation, JSON logs                         | `apps/api`                                            |
| Prisma 7 + PostgreSQL 17                                          | Data, with row-level security (RLS) per organisation    | `apps/api/prisma`, `apps/api/src/config/db.ts`        |
| Redis (ioredis)                                                   | Rate limiting, cron locks, Socket.io adapter            | api, worker                                           |
| Socket.io                                                         | Live updates (bell, maintenance board)                  | `apps/api/src/realtime`, `apps/web/src/lib/socket.ts` |
| node-cron + Postgres outbox                                       | Scheduled jobs and reliable notification delivery       | `apps/worker`                                         |
| Puppeteer                                                         | Renders HTML to PDF (receipts, statements, settlements) | `apps/worker/src/pdf`                                 |
| Nodemailer / React Email, web-push                                | Email and browser push                                  | `apps/worker`                                         |
| Cloudinary (or local disk driver)                                 | Private file storage with signed URLs                   | `apps/api/src/config/storage`                         |
| argon2, jose (JWT), arctic (Google OAuth)                         | Sign-in                                                 | `apps/api/src/modules/auth`                           |
| Vitest, Supertest, Playwright, k6, axe                            | Tests                                                   | `tests/`, `*.test.ts`, `apps/api/test`                |
| Docker Compose, Caddy, GitHub Actions, Azure VM                   | Build, deploy, rollback                                 | `infra/`, `.github/workflows`                         |
| VitePress, Sentry                                                 | The learning docs; error tracking                       | `apps/docs`, all apps                                 |

## How it starts

- Dev: `pnpm dev` starts the compose services (Postgres, Redis, Mailpit), then the API, worker and web together.
- API (`apps/api/src/server.ts`): load env (Zod, exits on a bad config), ping the database and Redis within
  2 seconds and exit if either is down, only then listen on the port; shuts down gracefully on SIGTERM.
- Worker (`apps/worker/src/index.ts`): load env, connect, register the cron jobs from `apps/worker/src/jobs/index.ts`.

## The life of one request

1. Browser calls `/api/...` with the cookies and an `X-Org-Id` header.
2. `requestId`, the Pino HTTP logger, `helmet`, JSON body parsing, cookies, then the CSRF check (`apps/api/src/app.ts`).
3. `requireUser` verifies the access JWT and checks the session row (`middleware/auth.ts`).
4. `requireMembership` reads `X-Org-Id` and checks an active membership (`middleware/org.ts`).
5. The route validates input with Zod, the controller calls a service.
6. The service runs `db.$tx(ctx, fn)`, which sets `app.org_id` etc. so Postgres RLS filters every row.
7. Errors go to `errorHandler`, which answers `{ error: { code, message, requestId } }`.
