# Decisions (ADRs)

An ADR (architecture decision record) is one page per key decision: the context, the options that were
considered, what was chosen, and the consequences you now live with. When you are asked "why did you build it
this way?", the answer is here.

| ADR                                                           | Decision                                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [ADR-001](/decisions/ADR-001-monorepo)                        | One pnpm monorepo with shared packages instead of many repos                                |
| [ADR-002](/decisions/ADR-002-multi-tenancy-rls)               | One shared schema, org_id on every row, enforced twice (service + Postgres RLS)             |
| [ADR-003](/decisions/ADR-003-auth-in-house)                   | Authentication built in-house on proven primitives                                          |
| [ADR-004](/decisions/ADR-004-money-in-poisha-and-pure-domain) | Money as integer poisha, billing maths in a pure package                                    |
| [ADR-005](/decisions/ADR-005-outbox-and-worker)               | Notifications and scheduled work through an outbox table and a worker                       |
| [ADR-006](/decisions/ADR-006-payments-sslcommerz-ipn)         | Online payments through SSLCommerz, money changes only on the validated IPN                 |
| [ADR-007](/decisions/ADR-007-realtime-socketio)               | Real-time updates with Socket.io and the Redis adapter                                      |
| [ADR-008](/decisions/ADR-008-files-cloudinary-signed-urls)    | Files in Cloudinary as authenticated assets, served by short-lived signed URLs              |
| [ADR-009](/decisions/ADR-009-pdf-puppeteer-in-worker)         | PDFs rendered by Puppeteer in the worker from HTML templates                                |
| [ADR-010](/decisions/ADR-010-hosting-azure-docker-caddy)      | One Azure VM with Docker Compose, Caddy and Cloudflare DNS; backups to Azure Blob           |
| [ADR-011](/decisions/ADR-011-ci-cd-staging-then-prod)         | GitHub Actions: checks on every PR, staging on merge, production by tag, automatic rollback |
| [ADR-012](/decisions/ADR-012-email-and-web-push)              | Email by Nodemailer over Resend SMTP; push by standard Web Push (VAPID)                     |
| [ADR-013](/decisions/ADR-013-stack-and-tooling)               | TypeScript everywhere on a React, Express, Prisma and Postgres 17 stack                     |
| [ADR-014](/decisions/ADR-014-agent-team-and-docs-follow-code) | An agent team builds and documents everything; docs always follow the code                  |

These are the decisions listed in `AGENTS.md` ("Key decisions") that shaped the architecture. The smaller choices
made while building (HTTP status codes left open, pinned package versions, why a migration was added) are one line
each in the "Decisions made during the build" list of `.agent/PROGRESS.md`; when one of them changes how a
feature works, the feature page says so.

Decisions not given their own page because they follow from the ones above: Leaflet and OpenStreetMap for maps
(no API key, free), Sentry for errors (see [Sentry from zero](/concepts/sentry-from-zero)), Pino for logs
(see [Logging](/concepts/logging)), and free tiers only for every outside service.
