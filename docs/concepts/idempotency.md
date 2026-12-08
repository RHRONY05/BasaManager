# Idempotency & unique constraints

> How BasaManager guarantees that re-running jobs, re-trying web requests, and concurrent operations never duplicate financial records.

## What problem it solves

In distributed web systems, network requests fail, connections timeout, and users double-click buttons. In background job runners, a worker process might crash mid-execution and be restarted by a supervisor, or multiple worker containers might run simultaneously behind a load balancer.

If bill generation is not idempotent, re-running the job could generate two or three bills for the same tenant in the same month. If a payment webhook is delivered twice by a gateway (a standard retry behaviour), a non-idempotent system would double-credit the tenant.

Idempotency means that performing an operation once has the exact same side effects as performing it multiple times:
`f(f(x)) === f(x)`.

## How it works here

BasaManager uses several layers, from strongest to weakest. The database is the source of truth; the others save work.

1. **Unique constraints and indexes** (in `apps/api/prisma/schema.prisma` and the SQL migrations):

   | Constraint                                                           | What it prevents                                                       |
   | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
   | `bills (org_id, lease_id, period_month)`                             | two bills for one lease in one month                                   |
   | `meter_readings (org_id, unit_id, period_month)`                     | two readings for one unit in one month                                 |
   | `bill_lines (org_id, bill_id)` where `kind = 'late_fee'`             | two late-fee lines on one bill                                         |
   | `payments (method, reference)` for bKash/Nagad, not rejected         | one claim per transaction reference (a reference cannot be used twice) |
   | `payment_intents.tran_id` unique                                     | two online-payment attempts with the same transaction id               |
   | `receipts (org_id, number)` and `(org_id, payment_id)`               | duplicate receipt numbers; two receipts for one payment                |
   | `units (org_id, building_id, label)`                                 | the same unit label twice in a building                                |
   | `leases (org_id, unit_id)` where status is pending, active or notice | two live leases on one unit                                            |
   | `invitations (org_id, email, role)` while open                       | two open invitations for the same person                               |
   | `outbox ((payload->>'dedupeKey'))` where the key exists              | the same reminder queued twice                                         |

2. **Locks around read-then-write.** A check followed by an insert is not safe by itself, so the service first takes a lock that makes the second caller wait: `pg_advisory_xact_lock(hashtext('<org>:<building>:<month>'))` at the start of `BillingService.runGeneration`; `SELECT ... FOR UPDATE` on the lease, the bill, the payment intent or the file row elsewhere (see [Transactions & locking](./transactions-and-locking.md)). After the lock, the code re-reads the state and does nothing if the work is already done.
3. **"Already done" is a success, not an error.** `runGeneration` returns `{ created, skipped }`; a second run reports `created: 0`. A gateway notification (IPN) for an intent that is already `confirmed` returns `already_confirmed` and changes nothing. A late fee is skipped when `late_fee_applied_at` is set.
4. **Same transaction for the side effect.** The outbox row is inserted in the same transaction as the event, so "event happened" and "message queued" are both true or both false.
5. **Redis locks for jobs** (`withJobLock`, see [Background jobs](./background-jobs.md)) avoid running a job twice; reminders also use a Redis `SET NX` key `reminder:sent:<bill>:<kind>` and release it if queueing fails.

Not built: an `Idempotency-Key` request header. The decision log defers it because the constraints above already make the money-moving routes safe to retry.

## Diagram

```mermaid
sequenceDiagram
  autonumber
  participant C as Client or worker
  participant S as BillingService.runGeneration
  participant DB as Postgres

  Note over C,DB: First run
  C->>S: generate {buildingId, month: 2026-11}
  S->>DB: BEGIN, advisory lock (org:building:month)
  S->>DB: existing bills for the month: none
  S->>DB: INSERT bills + bill_lines (one per active lease)
  S-->>C: {created: 10, skipped: 0}

  Note over C,DB: Second run (retry, double click, second worker)
  C->>S: generate {buildingId, month: 2026-11}
  S->>DB: BEGIN, advisory lock (waits if the first is still running)
  S->>DB: existing bills for the month: 10
  S-->>C: {created: 0, skipped: 10}
  Note over DB: unique (org_id, lease_id, period_month) is the last guard
```

## Gotchas

1. **Never rely on in-memory checks alone**:
   Checking `if (!exists) { insert(); }` in Node.js without a database unique constraint fails under concurrency. Two concurrent Node processes will both observe `!exists` and both execute `insert()`.
2. **Outbox rows go in the same transaction.** If the transaction commits, the row exists; if it rolls back, it does not. A job that wrote to the outbox after the commit could crash in between and lose the message.
3. **Idempotency vs Error Responses**:
   A billing generation run on an already-billed building is not an error; it gracefully reports that 0 new drafts were needed. Conversely, submitting conflicting readings or contradictory updates returns a 409 Conflict.

## Where in code

- `apps/api/src/modules/billing/billing.service.ts`: `runGeneration` (advisory lock, skip existing).
- `apps/api/src/modules/payments/sslcommerz.service.ts`: IPN handling locks the `payment_intents` row and returns `already_confirmed`.
- `apps/worker/src/lib/jobLock.ts`: `withJobLock`; `apps/worker/src/jobs/issueReminders.ts`: the `dedupeKey` and `reminder:sent:` keys; `apps/worker/src/jobs/applyLateFees.ts`: once-only late fee.
- `apps/api/prisma/schema.prisma` and `apps/api/prisma/migrations/` (for example `20261204000100_outbox_reminder_dedupe`): the constraints.
- Tests: `apps/api/test/billing/billing.int.test.ts` ("is idempotent: running several times (even concurrently) leaves exactly one bill per lease"), `apps/api/test/buildings/buildings-units.int.test.ts` (two concurrent unit labels), `apps/api/test/auth/invites.int.test.ts` (two concurrent accepts).

## Self-check

<details>
<summary>1. What stops two bills for the same lease in the same month?</summary>
The unique constraint on <code>bills (org_id, lease_id, period_month)</code>. The advisory lock and the "skip existing" check in <code>runGeneration</code> avoid ever hitting it in normal use.
</details>

<details>
<summary>2. What happens if a landlord double-clicks "Generate" within 100 ms?</summary>
Both requests start a transaction; the first takes the advisory lock for that organisation, building and month. The second waits, then sees the bills and reports <code>{ created: 0, skipped: N }</code>. No duplicates and no error.
</details>

<details>
<summary>3. Why is there a Redis lock for jobs when the database already prevents duplicates?</summary>
The database guarantees correctness; the Redis lock saves the work of two workers scanning and calculating the same thing, and keeps logs and job history clean.
</details>

<details>
<summary>4. What happens if SSLCommerz sends the same payment notification twice?</summary>
The second call finds the intent already <code>confirmed</code> (after taking <code>FOR UPDATE</code> on the intent row) and returns <code>already_confirmed</code>. No second payment, allocation or receipt is created.
</details>

<details>
<summary>5. Two staff both try to record the same bKash reference.</summary>
The partial unique index <code>payments (method, reference)</code> lets only one non-rejected claim exist; the other gets a duplicate-reference error (<code>DUPLICATE_REFERENCE</code>).
</details>

<details>
<summary>6. What does a second <code>POST /api/billing/generate</code> for an already-billed month return?</summary>
Success with <code>created: 0</code> and the number of skipped leases, because the requested end state already holds.
</details>
