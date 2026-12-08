# ADR-012: Email by Nodemailer over Resend SMTP; push by standard Web Push (VAPID)

- **Status:** accepted (planning, 2026-11-07; built in tasks V5 and V11)
- **Deciders:** Rony (owner) with the planning agent

## Context

Users get verification and reset mails, bill and receipt mails, and lock-screen alerts. Free tiers only, and the owner wants to see how push really works.

## Options considered

| Option                                                                       | For                                                                   | Against                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------- |
| Firebase Cloud Messaging for push                                            | Easy on Android                                                       | Vendor SDK in the client; hides the protocol |
| A mail API SDK                                                               | Convenient                                                            | Locks us to one vendor; SMTP is portable     |
| **Nodemailer over Resend SMTP; `web-push` with our own VAPID keys** (chosen) | Standard, portable, explainable; Mailpit catches mail in dev and test | iOS only supports push for an installed PWA  |

## Decision

Mail is sent from `notify.basamanager.rhrony05.me` using React Email templates; dev and test use Mailpit so tests never send real mail. Push uses the browser Push API, a service worker, and the `web-push` library with VAPID keys; dead subscriptions (404 or 410) are deleted. Both are sent by the worker from the outbox, and mail per address is rate limited (V16).

## Consequences

- Tests mock the push service.
- A bounced or limited mail is skipped silently so the response never reveals whether an address exists.

## Where to see it

[Notifications](/features/notifications), [Web Push from zero](/concepts/web-push-from-zero), [PWA and offline](/concepts/pwa-and-offline), `apps/worker/src/jobs/deliverOutbox.ts`.
