# Background jobs & cron

> How the worker process executes scheduled tasks, handles distributed Redis locks, and ensures reliable background processing.

## What problem it solves

Some work has to happen by itself on a schedule, with nobody pressing a button:

1. Activate future-dated leases when their start date arrives.
2. Generate each building's draft bills on its bill day, then apply late fees.
3. Deliver the outbox (email, push, in-app) and render PDFs.
4. Remind tenants before and after the due date, close resolved maintenance requests, send monthly statements.
5. Clean up: orphan uploads, finished outbox rows, expired sessions (see [Data lifecycle & deletion](./data-lifecycle-and-deletion.md)).

Running that inside the API process is a bad idea: a slow job would compete with user requests, every extra API
instance would run every job again, and a crash in a job could take the API down. So BasaManager runs a separate
**worker** process (`apps/worker`) that has no public HTTP routes, and protects each job with a Redis lock and
with database constraints.

Analogy: the API is the shop counter; the worker is the night cleaner with a checklist. A "do not disturb" sign
on the door (the lock) stops a second cleaner from starting the same room.

## How it works here

1. **Entry and registry.** [`apps/worker/src/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/index.ts)
   loads the env, connects Redis and Postgres (the worker's own `DATABASE_WORKER_URL`, a different database role
   from the API), and calls `startWorker`. [`apps/worker/src/jobs/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/index.ts)
   exports the `jobs` array: each job is `{ name, schedule, ttlMs, run }`.
2. **Scheduling.** [`apps/worker/src/boot.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/boot.ts)
   first pings Redis and exits with code 1 if it is unreachable (a worker that cannot take locks must not pretend
   to run). Then it registers every job with `node-cron` using `{ timezone: 'Asia/Dhaka' }`, so "00:10" means
   Dhaka time whatever the server clock says. A job that throws is logged and the next tick still runs.
3. **The lock.** [`apps/worker/src/lib/jobLock.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/lib/jobLock.ts)
   `withJobLock(redis, name, ttlMs, fn)` runs `SET lock:job:<name> <random token> NX PX <ttl>`. If the key already
   exists it returns `null` and the job is skipped. When `fn` finishes it releases the lock with a small Lua
   script that deletes the key **only if it still holds this run's token**, so a slow run whose lock already
   expired cannot delete the lock of the run that replaced it.
4. **The jobs** (all schedules are Asia/Dhaka; the lock key is `lock:job:<name>`):

   | Job (`name`)            | Schedule         | Lock TTL | What it does                                                                                   |
   | ----------------------- | ---------------- | -------- | ---------------------------------------------------------------------------------------------- |
   | `activate-due-leases`   | daily 00:05      | 60 s     | `pending` leases whose start date has come become `active` (and get their first bill when due) |
   | `generateBills`         | daily 00:10      | 120 s    | for buildings whose `bill_day` is today, `BillingService.runGeneration` makes the draft bills  |
   | `applyLateFees`         | daily 00:20      | 120 s    | one late-fee line per overdue bill, once (`late_fee_applied_at`)                               |
   | `autoCloseRequests`     | daily 01:00      | 120 s    | maintenance requests `resolved` for 7 days (`AUTO_CLOSE_DAYS`) become `closed`                 |
   | `retention`             | daily 03:30      | 120 s    | orphan uploads, lease documents after 365 days, outbox, sessions and tokens                    |
   | `monthlyStatements`     | 06:00 on the 1st | 120 s    | queues last month's statement PDFs                                                             |
   | `issueReminders`        | daily 09:00      | 120 s    | reminders 3 days before, on, 1 and 7 days after the due date                                   |
   | `recheckPaymentIntents` | every 10 minutes | 50 s     | asks SSLCommerz about online payments stuck `pending` for more than 30 minutes                 |
   | `renderReceipts`        | every minute     | 50 s     | renders receipt PDFs that have no file yet                                                     |
   | `renderStatements`      | every minute     | 120 s    | renders statement and settlement PDFs queued in the outbox                                     |
   | `deliverOutbox`         | every 15 seconds | 30 s     | claims pending outbox rows and sends them (see [outbox](./notification-pipeline-outbox.md))    |

5. **No user in the room.** Jobs run with the all-zero system user id and `role: null`. Cross-organisation
   queries use `orgId: null`; per-organisation work then opens `db.$tx` with that organisation's id so row-level
   security still scopes the writes. Suspended organisations are skipped by every job except
   `recheckPaymentIntents` and `renderReceipts` (they finish money and receipts already in flight).
6. **Idempotent by design.** The lock is a convenience, not the safety net. If two runs overlapped (a lock
   expired while a job was slow), the database still prevents double effects: unique `(lease_id, period_month)` for
   bills, `late_fee_applied_at` plus a row lock for late fees, `FOR UPDATE SKIP LOCKED` for outbox claims, and a
   Redis `reminder:sent:<bill>:<kind>` key plus a unique `dedupeKey` index for reminders
   (see [Idempotency](./idempotency.md)).
7. **History.** The billing, retention and other jobs write a `job_runs` row with their counts, which the admin health screen reads.

## Diagram

```mermaid
sequenceDiagram
  autonumber
  participant C as node-cron (Asia/Dhaka)
  participant W as Worker (job.run)
  participant R as Redis
  participant DB as Postgres ($tx)

  C->>W: 00:10 tick: generateBillsJob.run(ctx)
  W->>R: SET lock:job:generateBills token NX PX 120000
  alt lock acquired
    R-->>W: OK
    W->>DB: buildings where bill_day = today (Dhaka) and org active
    loop each building
      W->>DB: runGeneration: one draft per active lease, skip existing
    end
    W->>DB: INSERT job_runs
    W->>R: Lua: DEL lock only if token matches
  else another worker holds it
    R-->>W: null
    W-->>C: skipped, nothing happens
  end
```

## Gotchas

1. **TTL must exceed the run time.** If the lock expires while the job is still working, a second worker can start.
   That is why the TTLs are generous and why the database constraints exist as the last guard. The worker has no
   lock renewal.
2. **A crash does not deadlock the job.** If the process is killed, the key simply expires after its TTL and the
   next tick runs normally.
3. **cron time is Dhaka time, dates are Dhaka dates.** `getDhakaDate` in `generateBills.ts` turns "now" into the
   Dhaka calendar day; a job that used the UTC date would run on the wrong day for the first six hours of every day
   (see [Dates & time zones](./dates-and-timezones.md)).
4. **Tests move the clock.** Jobs take `ctx.now`, so tests never wait for midnight.
5. **Outbox delivery is not locked by one big row lock.** `deliverOutbox` runs every 15 seconds; rows are claimed
   with `FOR UPDATE SKIP LOCKED` inside the job, so even overlapping runs never send the same row twice.

## Where in code

- `apps/worker/src/index.ts`, `apps/worker/src/boot.ts` (startup, Redis fail-fast, cron registration, shutdown).
- `apps/worker/src/jobs/index.ts` (registry), one file per job in `apps/worker/src/jobs/`.
- `apps/worker/src/lib/jobLock.ts` (`withJobLock`), `apps/worker/src/lib/socketEmitter.ts` (real-time from the worker).
- Tests: `apps/worker/src/lib/jobLock.test.ts` (two concurrent calls, one runs), `apps/worker/src/boot.test.ts`,
  `apps/worker/src/jobs/billingJobs.test.ts`, `issueReminders.test.ts`, `retention.test.ts`, `deliverOutbox.test.ts`.

## Self-check

<details>
<summary>1. Why is the worker a separate process from the API?</summary>
Heavy or slow batch work must not compete with user requests, scaling the API must not multiply the jobs, and a job crash must not take the API down. The worker also uses its own database role.
</details>

<details>
<summary>2. How does <code>withJobLock</code> make sure only one worker runs a job?</summary>
<code>SET lock:job:&lt;name&gt; token NX PX ttl</code> is atomic: only the first caller creates the key. Everyone else gets <code>null</code> and skips. The release script deletes the key only when it still holds the caller's token.
</details>

<details>
<summary>3. What happens if a worker is killed in the middle of <code>generateBills</code>?</summary>
Each building's generation is its own database transaction, so a half-finished building rolls back. The Redis key expires after its 120-second TTL. The next run (tomorrow, or a landlord pressing Generate) skips bills that exist and creates the missing ones, because of the unique <code>(lease_id, period_month)</code> constraint and the existence check.
</details>

<details>
<summary>4. What happens if the lock expires while a slow job is still running and a second worker starts?</summary>
The database still protects the data: bills cannot be duplicated, a late fee is applied once because the row is locked and <code>late_fee_applied_at</code> is checked again inside the transaction, and outbox rows are claimed with SKIP LOCKED. The lock only avoids wasted work.
</details>

<details>
<summary>5. At what time in Bangladesh does the late fee job run, and why does it not run in UTC?</summary>
At 00:20 Asia/Dhaka. <code>node-cron</code> is registered with <code>timezone: 'Asia/Dhaka'</code>, and the job computes "today" as the Dhaka calendar day. In UTC, midnight in Dhaka is 18:00 the day before.
</details>

<details>
<summary>6. What happens at startup if Redis is down?</summary>
<code>startWorker</code> pings Redis, logs a fatal error and calls <code>exit(1)</code>. A worker that cannot take locks does not pretend to be running (test: <code>boot.test.ts</code>).
</details>
