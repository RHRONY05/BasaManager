# Learning path: BasaManager

**Resume here:** Module 0 · How the app is put together · no lesson started yet (setup only)
**Code at:** `08ca679` · **Last session:** 2026-12-08 (first-run scan, non-interactive)
**Progress:** 0 of 29 features understood

> Tick a box when the feature is finished. Each one says `understood` (you said it back)
> or `read` (you moved on without saying it back).

Setup note: the tools question (step 6) and the "approve the modules" questions (step 8) were not asked, because
the run was non-interactive. The tool levels in [profile.md](profile.md) are assumptions. Ask the student before the first lesson.

The project already ships its own ordered course: [docs/learning-path.md](../docs/learning-path.md). This path follows its
order, and each lesson should still read the code first.

## Module 0: The map

Why this comes first: every other module zooms into this picture.

- [ ] How the app is put together (M)
- [ ] How the app starts (S)
- [ ] The life of one request (M)

## Module 1: Foundations

Why this comes here: every feature relies on these.

- [ ] Config, errors and logging (`env.ts`, `ApiError`, Pino) (M)
- [ ] Multi-tenancy and RLS (`db.$tx`, policies) (L)
- [ ] Transactions and locking (L)

## Module 2: Identity and access

- [ ] Sign-up, verification, login (M)
- [ ] Sessions, refresh rotation and reuse detection (L)
- [ ] Google sign-in, invites, password reset (M)
- [ ] Roles and authorization (M)

## Module 3: Running the building

- [ ] Organisations and staff (M)
- [ ] Buildings and units (M)
- [ ] Tenants and leases (L)

## Module 4: The money

- [ ] Money, rounding, dates and time zones (M)
- [ ] Billing engine (L)
- [ ] Manual payments and receipts (L)
- [ ] Online payments and the IPN (L)
- [ ] Files, signed URLs and PDFs (M)

## Module 5: Keeping people informed

- [ ] Outbox and the worker (L)
- [ ] Real-time with Socket.io (M)
- [ ] Email and Web Push (L)
- [ ] Maintenance, notices, documents (M)

## Module 6: Reports, leaving, admin

- [ ] Dashboards and statements (M)
- [ ] Move-out and settlement (L)
- [ ] Data lifecycle: account deletion and retention (M)
- [ ] Admin (S)

## Module 7: Tests and shipping

- [ ] The test layers (unit, integration, e2e) (M)
- [ ] CI/CD, deploy and rollback (L)
- [ ] PWA and offline (M)

## Opened later

Shared pieces met along the way, treated as closed boxes until taught.

- [ ] Zod validation · first met in Config · taught in Config, errors and logging
- [ ] The injectable `clock` · first met in Billing · taught in Money, rounding, dates

## Not in this path

Nothing skipped yet. Known thin spots: none found in the scan.

## Weak spots

From quizzes and say-it-backs: date · idea · page section to reread.
