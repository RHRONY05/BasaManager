# Learning path

The order to study the docs in. Tick a box only when you could explain that page to someone else without
looking. The path follows the order the system was built in, so each step only needs what you already learned.
Every feature, concept, overview, operations and decision page is on this list exactly once.

**If you only have one hour, do Steps 1 to 3.** They give you the whole picture, how one request travels, and
the one idea (row-level security) that almost every later page assumes.

## Step 1: The big picture (about 20 minutes)

- [ ] [Start here](/): what BasaManager is and how these docs are organised.
- [ ] [System context](/overview/system-context): people, the app and the eight outside services in one picture.
- [ ] [Architecture](/overview/architecture): which containers run where.
- [ ] [Repo map](/overview/repo-map): every folder and what lives in it.
- [ ] [Glossary](/overview/glossary): keep it open; come back whenever a word is new.
- [ ] [ADR-001 Monorepo](/decisions/ADR-001-monorepo): why one repo with shared packages.

## Step 2: Follow one request (about 20 minutes)

- [ ] [Request lifecycle](/overview/request-lifecycle): browser to Express middleware to controller and back, plus the failure path.
- [ ] [Logging](/concepts/logging): how a request leaves a trail you can follow with its id.
- [ ] [Error codes](/reference/error-codes): the single error shape every failure uses.
- [ ] [Validation with Zod](/concepts/validation-with-zod): one shared schema checks the form and the API.

## Step 3: Who may see what (about 30 minutes, read slowly)

Row-level security is **new to you** and almost every later page assumes it. Do the first item before anything
else in Steps 4 to 10.

- [ ] [Multi-tenancy & row-level security](/concepts/multi-tenancy-and-rls): **new concept.** One shared database, `org_id` everywhere, and why Postgres enforces it as well as the code.
- [ ] [ADR-002 Multi-tenancy](/decisions/ADR-002-multi-tenancy-rls): the options that were rejected.
- [ ] [Data map](/overview/data-map): every table, who reads and writes it, how long it lives. Open the generated [Database schema](/database/README) beside it for the ER diagram.
- [ ] [Transactions & locking](/concepts/transactions-and-locking): `db.$tx`, row locks around money, why history cannot be deleted.

## Step 4: How it runs and how it is checked

- [ ] [Environments & config](/concepts/environments) and [Environment variables](/reference/env-vars): dev and test stacks, ports, database users, what each setting does.
- [ ] [Testing strategy](/concepts/testing-strategy): the layers and what each proves.
- [ ] [Docker & the VPS](/concepts/docker-and-vps) and [ADR-010 Hosting](/decisions/ADR-010-hosting-azure-docker-caddy).
- [ ] [CI/CD pipeline](/concepts/ci-cd) and [ADR-011 CI/CD](/decisions/ADR-011-ci-cd-staging-then-prod).
- [ ] [Sentry from zero](/concepts/sentry-from-zero): **new concept.** What an error tracker does and what the app sends it.
- [ ] [Backups](/concepts/backups) and [Backup & restore drill](/operations/backup-and-restore).
- [ ] The [Operations runbooks](/operations/): [Deploy](/operations/deploy), [Roll back](/operations/rollback), [Rotate a secret](/operations/rotate-a-secret), [Reading logs and Sentry](/operations/reading-logs-and-sentry), [Incident playbook](/operations/incident-playbook), [Load test](/operations/load-test).
- [ ] [ADR-013 Stack & tooling](/decisions/ADR-013-stack-and-tooling).

## Step 5: Who is using it

- [ ] [Auth & accounts](/features/auth): the flagship page. Sign-up, login, lockout, Google, verification, deletion.
- [ ] [Authentication & sessions](/concepts/authentication-and-sessions) and [ADR-003 Auth in-house](/decisions/ADR-003-auth-in-house).
- [ ] [Authorization](/concepts/authorization): user, membership via `X-Org-Id`, role, resource checks.
- [ ] [Caching & rate limiting](/concepts/caching-and-rate-limiting): Redis limiters, the lockout, the mail limits.

## Step 6: Landlords, buildings and leases

- [ ] [Organisations & staff](/features/organisations-and-staff)
- [ ] [Buildings & units](/features/buildings-and-units)
- [ ] [Tenants & leases](/features/tenants-and-leases)

## Step 7: The money

- [ ] [Money & rounding](/concepts/money-and-rounding) and [ADR-004 Money in poisha](/decisions/ADR-004-money-in-poisha-and-pure-domain).
- [ ] [Dates & time zones](/concepts/dates-and-timezones)
- [ ] [Idempotency & unique constraints](/concepts/idempotency)
- [ ] [Background jobs & cron](/concepts/background-jobs)
- [ ] [Billing](/features/billing)
- [ ] [Payments](/features/payments)
- [ ] [Payment gateways & webhooks](/concepts/payment-gateways-and-webhooks) and [ADR-006 SSLCommerz](/decisions/ADR-006-payments-sslcommerz-ipn).
- [ ] [File uploads & signed URLs](/concepts/file-uploads-and-signed-urls) and [ADR-008 Files](/decisions/ADR-008-files-cloudinary-signed-urls).
- [ ] [PDF generation](/concepts/pdf-generation) and [ADR-009 PDFs](/decisions/ADR-009-pdf-puppeteer-in-worker).
- [ ] [Receipts & statements](/features/receipts-and-statements)

## Step 8: Keeping people informed

- [ ] [Real-time with Socket.io](/concepts/realtime-socketio) and [ADR-007 Real-time](/decisions/ADR-007-realtime-socketio).
- [ ] [Notification pipeline (outbox)](/concepts/notification-pipeline-outbox) and [ADR-005 Outbox & worker](/decisions/ADR-005-outbox-and-worker).
- [ ] [Web Push from zero](/concepts/web-push-from-zero): **new concept.** VAPID, service workers, subscriptions. See also [ADR-012 Email & push](/decisions/ADR-012-email-and-web-push).
- [ ] [PWA and offline](/concepts/pwa-and-offline)
- [ ] [Notifications](/features/notifications)
- [ ] [Maintenance](/features/maintenance)
- [ ] [Notices](/features/notices)
- [ ] [Documents](/features/documents)

## Step 9: Reports, leaving and admin

- [ ] [Dashboards & reports](/features/dashboards-and-reports)
- [ ] [Admin](/features/admin)
- [ ] [Move-out & settlement](/features/move-out): Rule 7, the final prorated bill and the end-lease transaction.
- [ ] [Data lifecycle & deletion](/concepts/data-lifecycle-and-deletion): **new concept, read slowly.** Delete, anonymise or keep; the retention job; account deletion.

## Step 10: Hardening and how it was built

- [ ] [Security checklist](/concepts/security-checklist): the OWASP map and the V16 review findings.
- [ ] [ADR-014 Agent team & docs](/decisions/ADR-014-agent-team-and-docs-follow-code): how this project was made, and the [Decisions index](/decisions/).

- [ ] [Revision guide](/revision-guide): 92 active-recall questions across the whole system, with answers that point to the code. Use it last, to find what you have not understood yet.

When you finish, pick any feature page and answer its Self-check out loud before opening the answers. If you
cannot, that is the page to read again.
