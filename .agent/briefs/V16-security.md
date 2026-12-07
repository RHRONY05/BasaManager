# Brief V16-security — fixes from the Opus whole-app security review (2026-12-06, main 4e09aa9)

Lead decisions (final). Tests first for M1, M3, L1, L3 (test-designer), then builder.

- **H1 (high) real client IP behind Cloudflare:** `infra/caddy/Caddyfile` `(app)` snippet `reverse_proxy` gets `header_up X-Forwarded-For {client_ip}`; keep `trust proxy 1`. DevOps applies on staging + prod and proves `sessions.ip` / rate-limit key = client IP (not a Cloudflare edge). Update `02-ARCHITECTURE.md` (proxy/IP section) and `docs/operations`.
- **M1 unverified accounts:** `requireVerifiedEmail` middleware → 403 `EMAIL_NOT_VERIFIED` (add to 04 error codes + shared) on `POST /buildings`, `POST /leases`, `POST /org/invites`, lease tenant invite. Redis limiter per recipient email (`rl:mail:<sha256(email)>`, 3/hour) in signup, resend-verification, forgot-password, invites (silently skip sending when exceeded; response unchanged). Per-org invite cap 50/day → 429 `RATE_LIMITED`. e2e/int helpers that sign up and create buildings must verify the email (Mailpit link or helper) — fix helpers, never the assertions of other tests. Spec 01 A1 already says this.
- **M2 decompression bomb:** `sharp(buffer, { limitInputPixels: 40_000_000, sequentialRead: true })` everywhere in files.service; sharp errors → 415 `UNSUPPORTED_MEDIA_TYPE`; `sharp.concurrency(1)`. Unit test with a 16000×16000 PNG.
- **M3 proof-file reuse:** `recordPayment` requires the proof file `uploadedBy = ctx.userId` and not linked to another payment (409 `CONFLICT` otherwise). Int test: caretaker of building 1 cannot attach building 2's proof.
- **L1 enumeration/lockout:** while locked, login returns the same 401 `INVALID_CREDENTIALS` (no `ACCOUNT_LOCKED` in the response); the lock still applies; first lock sends the existing security-alert email to the account owner. Signup with an existing email behaves like a new one from the outside (same status, same cookie behaviour as far as possible without creating a session — document what remains different). Update 04 + `docs/features/auth.md`.
- **L2 secret defaults:** no `.default()` for `JWT_SECRET` / `STORAGE_URL_SECRET` outside `APP_ENV` dev/test; staging/prod refuse to start when missing or equal to the dev value. Unit test.
- **L3 change-password:** `verifyUserPasswordWithLockout` + `authSensitiveLimiter`.
- **L4:** `.max(256)` on every password field in `packages/shared/src/api/auth.ts` (+ OpenAPI regen).
- **L5 CSP:** drop bare `wss:` from `connect-src` (keep `'self'` + the Sentry ingest host actually used); docs host gets the strict CSP from the review. DevOps applies; securityheaders.com grade A on staging is the AC.
- **Notifications grant (08 nit):** migration `REVOKE INSERT, UPDATE, DELETE ON notifications FROM bm_app; GRANT UPDATE (read_at, updated_at) ON notifications TO bm_app;` — first check whether V15 account deletion deletes notifications as `bm_app` (if so keep DELETE). Move the two test inserts in `notifications.int.test.ts` (lines ~192, ~454) to the owner/worker client (test-designer does this).
- **Deps:** `pnpm.overrides` `"glob@>=13 <14.0.6": ">=14.0.6"`; `pnpm audit --prod` clean.

Plus the rest of V16 from 08-TASKS: `isolation.spec.ts`, `a11y.spec.ts`, `visual.spec.ts`, `pwa.spec.ts`; `tests/load/smoke.js` (k6, 09 § Load) run on staging by DevOps; local prod-build Lighthouse vs 09 targets; restore drill once (DevOps).
