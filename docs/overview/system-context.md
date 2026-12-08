# System context (level 0)

> Written in task V3, completed in task V17. The whole system in one picture: who uses it and which outside services it depends on.

![System context, level 0](/diagrams/architecture/level-0-context.svg)

## Reading the picture

- **Four kinds of people.** A **landlord** owns one organisation and manages everything in it. A **caretaker** is
  staff and only sees the buildings they are assigned to. A **tenant** only sees their own lease. The **platform
  admin** runs the service itself (suspend an organisation, read job health). One email address can hold several roles, in different organisations.
- **One application**, shown as a single box here: a React web app installed as a PWA, an API, and a worker for
  scheduled and background work. Its own data lives in **Postgres** (with row-level security by organisation)
  and **Redis** (job locks, rate limits, the real-time adapter). No outside service holds the source of truth
  for rent, bills or payments.
- **Eight outside services**, each used for one job:

| Service            | Job                                                     | Where to read more                                                   |
| ------------------ | ------------------------------------------------------- | -------------------------------------------------------------------- |
| Google sign-in     | "Continue with Google" (OAuth with PKCE)                | [Auth & accounts](/features/auth)                                    |
| SSLCommerz         | Online payments (sandbox only)                          | [Payments](/features/payments)                                       |
| Cloudinary         | Private file storage, served by expiring links          | [File uploads & signed URLs](/concepts/file-uploads-and-signed-urls) |
| Resend             | Sends email over SMTP                                   | [Notifications](/features/notifications)                             |
| Web Push services  | Browser vendors' relays that deliver lock-screen alerts | [Web Push from zero](/concepts/web-push-from-zero)                   |
| Sentry             | Receives errors and performance data                    | [Sentry from zero](/concepts/sentry-from-zero)                       |
| Azure Blob Storage | Holds the nightly database dumps                        | [Backups](/concepts/backups)                                         |
| OpenStreetMap      | Map tiles shown in the browser (no API key)             | [Buildings & units](/features/buildings-and-units)                   |

In development and tests none of these is called: mail goes to Mailpit, files to the local disk driver, and
payments and push are mocked.

## Where next

[Architecture (level 1)](/overview/architecture) opens the box: which containers run where. Each feature page then
has its own level 1 and level 2 diagrams.
