# ADR-013: TypeScript everywhere on a React, Express, Prisma and Postgres 17 stack

- **Status:** accepted (planning, 2026-11-07; versions fixed in task V0)
- **Deciders:** Rony (owner) with the planning agent

## Context

One small team of agents and one owner who must understand all of it. Fewer languages and well-known tools make that possible.

## Options considered

| Option                                                                                                                                                                  | For                                                   | Against                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Different language per tier                                                                                                                                             | Best tool per job                                     | Two type systems, the API contract can drift                                                      |
| A full-stack framework (Next.js)                                                                                                                                        | One deploy                                            | Hides the API and worker split the project teaches                                                |
| **TypeScript strict in every package**: React + Vite + React Router + TanStack Query + Tailwind v4 + shadcn/ui; Express 5 + Prisma 7 + Zod + Pino; Postgres 17 (chosen) | One language; Zod schemas shared between form and API | Prisma 7 needs a driver adapter (`@prisma/adapter-pg`); raw SQL is still needed for RLS and locks |

## Decision

Versions are the newest stable inside the major the docs name (TypeScript 5.9 because typescript-eslint supports it, Prisma 7 because 8 was a release candidate). A package younger than the pnpm `minimumReleaseAge` policy is never added. Schema changes happen only through Prisma migrations, with RLS in SQL migrations.

## Consequences

- Shared code stays erasable TypeScript (no `enum`) because `scripts/openapi.mjs` runs it with Node type stripping.
- Pages load as `React.lazy` inside a keyed `Suspense` so navigation shows the new skeleton at once.

## Where to see it

[Repo map](/overview/repo-map), [Validation with Zod](/concepts/validation-with-zod), [Environment variables](/reference/env-vars), `package.json`, `apps/`.
