# Security checklist

> Scope: the OWASP Top 10 as it applies to BasaManager, and the findings of the whole-app security review
> of 2026-12-06 (brief `.agent/briefs/V16-security.md`) with what was done about each.

## What problem it solves

Each feature page has its own "Security" section, but nobody reads all of them at once. This page is the
single list a reviewer (or the owner, explaining the app) walks through: every class of attack, where the
app stops it, and the findings of the last review with their status.

## How it works here

### OWASP Top 10, mapped

| OWASP 2021                    | Where it is stopped                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01 Broken access control     | Membership + role + building/lease scope in every service, `NOT_FOUND` for "not yours", Postgres row-level security as the second lock, table/column grants |
| A02 Cryptographic failures    | argon2id passwords, tokens stored as SHA-256 hashes, HS256 JWT with a per-environment `JWT_SECRET`, HMAC-signed expiring file URLs, TLS by Caddy            |
| A03 Injection                 | Zod at every boundary, Prisma queries, `$queryRaw` tagged templates only (no string concatenation)                                                          |
| A04 Insecure design           | Payments change only from the validated IPN, lease row locked before money changes, outbox written in the same transaction                                  |
| A05 Security misconfiguration | `helmet` headers and CSP, staging/prod refuse to start with dev secrets or `PAYMENTS_MOCK`, `COOKIE_SECURE` required                                        |
| A06 Vulnerable components     | `pnpm audit --prod` in CI (no high/critical), overrides in `pnpm-workspace.yaml`, CodeQL, gitleaks                                                          |
| A07 Identification & auth     | Lockout, per-IP limiters, rotating refresh tokens with reuse detection, verified email before creating data, no account enumeration                         |
| A08 Software & data integrity | SSLCommerz validation API before any money changes, CI-built images from GHCR, migrations as the only schema change                                         |
| A09 Logging & monitoring      | Pino JSON logs with request IDs and redaction, Sentry, security-alert emails                                                                                |
| A10 SSRF                      | The server fetches only fixed hosts (SSLCommerz, Google, Cloudinary); no user-supplied URL is fetched                                                       |

### Review findings (2026-12-06) and status

| Id  | Finding                                                                                                    | Fix                                                                                                                                                                                                                            | Status                 |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| H1  | Behind Cloudflare the API saw the edge IP, so per-IP limits and `sessions.ip` were wrong                   | Caddy forwards the real client IP (`X-Forwarded-For {client_ip}`)                                                                                                                                                              | DevOps, see operations |
| M1  | An unverified account could create buildings and leases and make the app mail anyone                       | `requireVerifiedEmail` → `403 EMAIL_NOT_VERIFIED` on `POST /buildings`, `/leases`, `/leases/:id/resend-invite`, `/org/invites`; 3 mails per address per hour (silent skip); 50 staff invites per org per day (`429`)           | **Fixed (V16)**        |
| M2  | A tiny PNG that decodes to hundreds of megapixels could exhaust API memory (decompression bomb)            | sharp `limitInputPixels: 40 000 000`, `sequentialRead`, `sharp.concurrency(1)`, header check before decoding; `415 UNSUPPORTED_MEDIA_TYPE`                                                                                     | **Fixed (V16)**        |
| M3  | Staff could attach any proof file of the org (another building's) to a payment, or reuse one               | The proof must be uploaded by the caller and not linked to another payment (file row locked); otherwise `409 CONFLICT`. Same rule for tenant claims                                                                            | **Fixed (V16)**        |
| L1  | `423 ACCOUNT_LOCKED` told strangers that an email exists                                                   | A locked account answers `401 INVALID_CREDENTIALS` like a wrong password; the owner gets an "Account locked" email. Duplicate signup: same body, same argon2 time, same CSRF cookie (no session cookies, documented in 04-API) | **Fixed (V16)**        |
| L2  | `JWT_SECRET` (and the storage URL secret) had a dev default that would also apply in staging/prod          | Defaults only for `APP_ENV` dev/test; staging/prod refuse to start when missing or equal to the dev value                                                                                                                      | **Fixed (V16)**        |
| L3  | `POST /me/change-password` (and `DELETE /me`) had no lockout, so a stolen session could guess the password | Same lockout helper as login on both routes (plus the existing per-IP `authSensitive` limit); the lock alert counts against the mail limit                                                                                     | **Fixed (V16)**        |
| L4  | Password fields had no maximum, so a megabyte password cost a full argon2 run                              | `.max(256)` on every password field in the shared schemas                                                                                                                                                                      | **Fixed (V16)**        |
| L5  | CSP allowed any `wss:` host; the docs site had no strict CSP                                               | `connect-src 'self'` + the Sentry ingest host; strict CSP on the docs host                                                                                                                                                     | DevOps, see operations |
| —   | `bm_app` could insert, update and delete any column of its own notifications                               | Migration `20261207000000_notifications_app_grants`: only `select` + `update (read_at, updated_at)`                                                                                                                            | **Fixed (V16)**        |
| —   | `glob` advisory (moderate) through `@sentry/node`                                                          | Override `glob@>=13 <14.0.6` → `^14.0.6`                                                                                                                                                                                       | **Fixed (V16)**        |

## Diagram

![Security checklist: the locks a request passes, in order](../diagrams/security-checklist/l1-security-layers.svg)

Read it left to right. Every yellow box is a guard that can refuse the request with the status shown under
it; the first refusal ends the request. Postgres is the last lock: even a bug above it cannot read another
organisation's rows or write columns the API has no grant for. The same guards in more detail are in
[Authorization](./authorization.md) and [Authentication & sessions](./authentication-and-sessions.md); this
page is the checklist over them.

## Gotchas

- A limit that answers differently when it triggers becomes an oracle. The mail limiter and the lockout both
  keep the response identical and tell the real owner by email instead.
- Defense in depth means the service check **and** RLS **and** the grant. The notifications grant is the third
  lock: even a bug that skipped the service could not insert a fake notification as the API.
- Image limits must hold before decoding: checking the file size is not enough, a 300 KB PNG can be 256 Mpx.
- A secret with a default is a secret someone forgot to set. Only dev/test may fall back.

## Where in code

- `apps/api/src/middleware/auth.ts` (`createRequireUser`, `requireVerifiedEmail`), `middleware/rateLimit.ts`,
  `middleware/csrf.ts`
- `apps/api/src/modules/auth/auth.helpers.ts` (`verifyUserPasswordWithLockout`), `apps/api/src/lib/mailLimiter.ts`
- `apps/api/src/modules/files/files.service.ts` (`processImage`, `MAX_INPUT_PIXELS`)
- `apps/api/src/modules/payments/payments.service.ts` (`assertProofUsable`)
- `apps/api/src/config/env.ts` (secret rules), `packages/shared/src/api/auth.ts` (`PASSWORD_MAX_LENGTH`)
- `apps/api/prisma/migrations/` (RLS, grants)
- Tests: `apps/api/test/auth/email-verified.int.test.ts`, `auth/security-v16.int.test.ts`,
  `payments/proof-reuse.int.test.ts`, `notifications/grants.int.test.ts`, `tenant-isolation.int.test.ts`,
  `apps/api/src/config/env.test.ts`, `apps/api/src/modules/files/files.service.test.ts`

## Self-check

1. Why does a locked account answer 401 instead of 423?
   <details><summary>Answer</summary>Only an existing account can be locked, so a "locked" answer tells a stranger the email is registered. The owner learns about the lock from the security-alert email.</details>
2. The 4th password-reset request for one address in an hour sends nothing. Why is the response still 200 with the same body?
   <details><summary>Answer</summary>A different answer would let anyone probe which addresses exist (only existing accounts get mail) and would show that the limit triggered. Silently skipping keeps both secret.</details>
3. **What happens if** a caretaker of building 1 sends the `proofFileId` of a photo uploaded in building 2?
   <details><summary>Answer</summary>`assertProofUsable` sees the file was uploaded by someone else and answers 409 CONFLICT; no payment is created.</details>
