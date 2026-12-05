# Data lifecycle & deletion

> What happens to data when a lease ends, a user deletes their account, an upload is abandoned or time simply passes: what is **deleted**, what is **anonymised** and what is **kept**, and who does it. Written in task V15 from the merged code. This is **new to you**: read it slowly, it explains why the database still has a row for someone who "deleted" their account.

## What problem it solves

An app that only ever adds data becomes a liability. A tenant who leaves should not leave their ID card in storage forever, a user who asks to be forgotten should be forgotten, and abandoned uploads, spent queue rows and dead sessions should not pile up. But a landlord also needs the **financial history**: a bill, a payment and a receipt must stay true years later, even if the person who paid has gone.

These two needs pull in opposite directions, so BasaManager uses three different tools, chosen per kind of data:

| Tool          | What it means                                                                                                  | Used for                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Delete**    | The row and any stored file are gone for good.                                                                 | Personal documents, sessions, tokens, push subscriptions, orphan uploads |
| **Anonymise** | The row stays (so foreign keys and history still work) but everything that identifies a person is overwritten. | The `users` row of someone who deletes their account                     |
| **Keep**      | Nothing changes. These tables are append-only history with no delete permission for the API or the worker.     | Bills, payments, allocations, receipts, deposit and credit entries       |

Analogy: a shop's till roll. You can shred the customer's loyalty card and scrub the name from the file (delete and anonymise) but you must keep the till roll itself, because the accountant needs it (keep).

## How it works here

### The rules, in one table (matches `.agent/03-DATABASE.md` "Lifecycle & deletion")

| Event                           | Deleted                                                                                                                                                    | Anonymised                                 | Kept                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Lease ends (move-out)           | Nothing yet                                                                                                                                                | Nothing                                    | Lease, bills, deposit entries, settlement JSON; tenants' memberships become `removed`; documents wait 365 days |
| 365 days after the lease ended  | The lease's `documents` rows, their `files` rows and stored objects                                                                                        |                                            | Everything else on the lease                                                                                   |
| User deletes their account (A8) | Sessions, OAuth links, push subscriptions, notification preferences, auth tokens, caretaker assignments, their own uploads, a sole tenant's NID front/back | `users`: email, name, phone, password hash | Bills, payments, receipts, maintenance history, notices (they now show "Former user #...")                     |
| Upload never attached           | After 24 hours: the `files` row and the stored object                                                                                                      |                                            |                                                                                                                |
| Storage delete failed           | Retried daily by the retention job until the object is gone                                                                                                |                                            | The `files` row as a "tombstone" (`deleted_at` set) meanwhile                                                  |
| Outbox row finished             | After 30 days if `status = 'done'`                                                                                                                         |                                            | `pending`, `processing` and `failed` rows, whatever their age                                                  |
| Session or token expired        | Sessions 60 days after expiry; auth tokens as soon as they have expired                                                                                    |                                            |                                                                                                                |
| Organisation suspended          | Nothing, and the retention job skips its documents and files                                                                                               |                                            | All of it                                                                                                      |
| Payment, bill, deposit entry    | Never (a payment is voided, a bill is corrected with an adjustment)                                                                                        |                                            | Forever                                                                                                        |

### Account deletion (A8, `DELETE /api/me`)

The user types `DELETE` and their password. `UsersService.deleteAccount` then runs these steps. **The order of the refusals matters**:

1. **Load the user.** Missing or already deleted: 401.
2. **Check the password** (argon2). Wrong, or the account has no password (Google-only): 401 `INVALID_CREDENTIALS`. This is first on purpose: someone who does not know the password must not be able to learn, from a different error, that the account owns an organisation.
3. **Open one transaction and lock the user row** (`SELECT ... FOR UPDATE`). If two deletions race, the loser sees `deleted_at` already set and gets 401.
4. **Landlord check.** An active landlord membership means the user owns an organisation: 409 `LANDLORD_MUST_TRANSFER` ("ask the platform admin to transfer or close it first"). Nothing has been changed yet.
5. **For every membership**, switching `app.org_id` inside the same transaction (organisation rows are protected by row-level security): find the leases where this user is the **only** tenant; delete their own uploads and, for those sole leases, the `nid_front` and `nid_back` documents (the `documents` row is deleted, the `files` row is tombstoned with `deleted_at`); delete their `caretaker_buildings` rows; set the membership `removed`. NID documents of a lease with a **co-tenant** are kept, and the landlord's own agreement upload is kept.
6. **Delete personal rows** outside any organisation: sessions, OAuth accounts, push subscriptions, notification preferences, auth tokens.
7. **Anonymise the user:** email becomes `deleted+<id>@invalid`, full name `Former user #<first 8 characters of the id>`, phone and password hash `null`, `deleted_at` set. The row stays so every foreign key (a payment's `recorded_by`, a maintenance event's `actor_id`, a notice's `created_by`) still points somewhere.
8. **Commit.**
9. **After the commit:** delete each stored object (`storage.delete`), then hard-delete its `files` row. If the storage call fails, the tombstone stays and the retention job retries (part 3 below). Then `emitSessionRevoked` disconnects the user's open sockets.

### The retention job

`retentionJob` in `apps/worker/src/jobs/retention.ts` runs daily at 03:30 Asia/Dhaka, behind a Redis lock so only one worker runs it. It does five independent parts; each item is handled on its own, and an error on one item is logged and skipped, never stopping the rest. At the end it writes one `job_runs` row with the counts of every part.

1. **Lease documents, 365 days.** Documents of a lease with status `ended` or `ended_with_dues` and `end_date` more than 365 calendar days before today (Asia/Dhaka). Each one is locked (`FOR UPDATE`), re-checked, the `documents` row deleted and the `files` row tombstoned in one transaction; then the stored object is deleted, then the `files` row.
2. **Orphan uploads, 24 hours (#37).** A `files` row of kind `document`, `maintenance_photo` or `payment_proof` that no document, maintenance event or payment proof references, older than 24 hours, up to 200 per run. It takes the same row lock the attach step takes, so an upload being attached right now is never deleted under it. System PDFs (receipt, statement, settlement) are never orphans.
3. **Retry failed object deletes.** `files` rows with `deleted_at` set and `object_deleted_at` empty, oldest first, up to 100 per run. When the delete finally works, `document` kind rows are hard-deleted and other kinds get `object_deleted_at`.
4. **Done outbox rows, 30 days.** Only `status = 'done'`.
5. **Sessions and tokens.** `sessions` expired more than 60 days ago (kept that long as evidence for reuse detection), `auth_tokens` already expired.

Parts 1 to 3 only look at **active** organisations. A suspended organisation keeps everything until it is reactivated.

## Diagram

![The retention job: five parts and what each removes](../diagrams/data-lifecycle/retention-job.svg)

The five parts are independent; only parts 1 to 3 skip suspended organisations. The totals land in one `job_runs` row, which the admin health screen can show.

Account deletion in sequence:

```mermaid
sequenceDiagram
  autonumber
  participant U as User (account page)
  participant S as UsersService.deleteAccount
  participant DB as Postgres (one transaction)
  participant ST as Storage
  participant IO as Socket.io

  U->>S: DELETE /api/me {password, confirmation: DELETE}
  S->>DB: load user
  S->>S: verifyPassword (wrong: 401, before anything else)
  S->>DB: BEGIN, SELECT ... FOR UPDATE users
  alt active landlord membership
    S-->>U: 409 LANDLORD_MUST_TRANSFER (nothing changed)
  end
  loop every membership
    S->>DB: set app.org_id, delete own uploads + sole-tenant NIDs, drop caretaker links, membership removed
  end
  S->>DB: delete sessions, oauth, push, preferences, tokens
  S->>DB: anonymise users row
  S->>DB: COMMIT
  S->>ST: delete stored objects, then files rows
  Note over S,ST: a failure keeps the tombstone, retention retries
  S->>IO: emitSessionRevoked (disconnect sockets)
  S-->>U: 200 {deleted: true}
```

## Gotchas

- **"Deleted" does not mean the `users` row is gone.** It means anonymised. Searching the database for the person's email finds nothing; a payment they made still points at a user row now called "Former user #...". That is intended, and it is what 03-DATABASE specifies.
- **A tombstone is not a bug.** `files.deleted_at` set and `object_deleted_at` empty means "the database says gone, the storage call has not succeeded yet". Reads treat a tombstoned file as 404 immediately; the retention job finishes the job.
- **Storage deletes can never be part of the transaction.** A database can roll back; Cloudinary cannot. That is why the row is tombstoned inside the transaction and the object is deleted after the commit, with a daily retry as the safety net.
- **A suspended organisation is frozen, not cleaned.** If you expect 365-day documents to disappear and they do not, check the organisation's status.
- **The 365 days count from `end_date` in Asia/Dhaka**, not from when the landlord pressed the button, and not in UTC (a UTC evening can already be the next Dhaka day).
- **Anonymising covers the account's identity fields only.** Free text a user wrote (a maintenance comment, a payment note) is not rewritten; 03-DATABASE only promises that the history stays and shows the anonymised name.
- **Google-only accounts.** The API accepts only a password for deletion. A user who signed up only with Google (no password hash) gets 401 and cannot delete the account from the app today. `.agent/04-API.md` mentions a `googleReauth` alternative that the code does not implement.
- **Landlords cannot delete themselves.** They must ask the platform admin to transfer or close the organisation first.

## Where in code

- [`apps/api/src/modules/users/users.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/users/users.service.ts): `deleteAccount` (the steps above), route in `apps/api/src/modules/users/users.routes.ts`, request schema `deleteAccountRequestSchema` in `packages/shared/src/api/auth.ts`.
- [`apps/worker/src/jobs/retention.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/retention.ts): `runRetention`, `retentionJob`, `subtractCalendarDays`; lock helper `apps/worker/src/lib/jobLock.ts`.
- `apps/api/src/modules/leases/moveout.service.ts`: removes tenants' memberships at lease end (see [Move-out & settlement](../features/move-out.md)).
- `apps/api/src/realtime/emit.ts`: `leaveBuildingRooms`, `leaveOrgRoom`, `emitSessionRevoked`.
- Tests: `apps/api/test/account/delete-account.int.test.ts`, `apps/api/test/retention/retention-v15.int.test.ts`, `apps/api/test/documents/retention.int.test.ts`, `apps/worker/src/jobs/retention.test.ts`.
- Rules: `.agent/03-DATABASE.md` "Lifecycle & deletion"; stores and retention per table in [Data map](../overview/data-map.md).

## Self-check

<details>
<summary>1. A tenant deletes their account. The landlord opens last month's payments. What do they see?</summary>
The payments are all there, shown under "Former user #xxxxxxxx" with an `@invalid` email. The `users` row was anonymised, not removed, so the foreign key from the payment still resolves (test: "the landlord still sees bills and payments, now under Former user").
</details>

<details>
<summary>2. What happens if a landlord who owns an organisation tries to delete their account with the wrong password?</summary>
401 `INVALID_CREDENTIALS`, not 409. The password is checked before the ownership check so the error cannot reveal that the account owns an organisation. With the right password they get 409 `LANDLORD_MUST_TRANSFER`, and nothing is changed.
</details>

<details>
<summary>3. What happens if Cloudinary is down when an account is deleted?</summary>
The database part has already committed: the user is anonymised and the `files` rows are tombstoned (`deleted_at` set). The failed object delete is logged. The next retention run (03:30) retries up to 100 tombstoned files per run, oldest first, until the object is gone.
</details>

<details>
<summary>4. Why is an upload deleted only after 24 hours and not immediately when it is not attached?</summary>
A user may still be filling in the form that will attach it. The job also takes the same row lock the attach uses, so an attach and the sweep can never both win (test: "an attached file survives a concurrent run").
</details>

<details>
<summary>5. Which outbox rows does retention delete?</summary>
Only `done` rows older than 30 days. `pending`, `processing` and `failed` rows stay however old they are, because they are either still work to do or evidence for the admin health screen.
</details>

<details>
<summary>6. A lease ended 400 days ago. Its documents are still there. Why might that be?</summary>
Most likely the organisation is suspended (parts 1 to 3 skip it), or the job has not run, or the storage delete failed and the tombstone is waiting for a retry. Check `job_runs` for the `retention` job's last row and the organisation's status.
</details>

<details>
<summary>7. Two tabs both press "Delete my account" at the same moment. What happens?</summary>
The first takes the `FOR UPDATE` lock on the user row; the second waits, then finds `deleted_at` set and gets 401. Exactly one anonymisation happens (test: "two concurrent deletions").
</details>

<details>
<summary>8. Why are bills and payments never deleted when the person leaves?</summary>
The landlord's accounts and receipts depend on them, and the API and worker roles have no delete permission on those history tables, so even a bug cannot remove them. Personal identity is removed from the user row instead.
</details>
