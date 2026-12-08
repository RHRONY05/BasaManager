# Dates & time zones

> How BasaManager handles calendar boundaries, lease start dates, billing days, and grace periods strictly in Asia/Dhaka time.

## What problem it solves

Date and time bugs are notoriously subtle in server and web applications. When a server running in UTC or on a cloud platform (e.g. Azure East US or UK) generates bills at midnight UTC, it is already 06:00 AM in Bangladesh. Worse, if a developer uses local browser time or system time for calendar comparisons, a lease starting on the 1st of November might be evaluated as October 31st depending on client time zone offsets.

In BasaManager, rental billing, grace periods, lease activations, and meter reading cycles follow the statutory and commercial calendar of Bangladesh (`Asia/Dhaka`, UTC+6, no Daylight Saving Time). A bill due on "10 November 2026" means midnight at the end of 10 November in Dhaka time, not in London or San Francisco.

## How it works here

1. **One zone, named explicitly.** Every place that needs "today" or "this month" asks for the Dhaka calendar day instead of using the server's local time:
   - API: `getDhakaDateString()` in [`apps/api/src/lib/clock.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/lib/clock.ts) formats the clock's "now" with `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' })`, which yields `YYYY-MM-DD`.
   - Worker: `getDhakaDate()` in [`apps/worker/src/jobs/generateBills.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/generateBills.ts) returns `{ todayStr, dayOfMonth, monthStr }` the same way.
   - Web: `todayDhaka()` in `apps/web/src/lib/dates.ts`, and `formatDate`, `formatShortDate`, `formatMonth` in `apps/web/src/lib/format.ts` print dates in `Asia/Dhaka`.
2. **An injectable clock.** All API code calls `clock.now()` (class `Clock` in the same file), never `new Date()`. `CLOCK_OVERRIDE` (an ISO string in the environment) or `clock.set(...)` in a test freezes or moves time. `packages/shared/src/clock.ts` shares the same "now" with the Zod validators, so "payment date not in the future" uses the test clock too.
3. **Dates are dates, instants are instants.** `timestamptz` columns (`created_at`, `issued_at`, `late_fee_applied_at`) hold exact instants (stored in UTC). Calendar values are Postgres `date` columns: `due_date`, a lease's `start_date`, and `period_month`, which is always the first day of the month (a check constraint `period_month = date_trunc('month', period_month)` enforces it). The API takes a month as the string `2026-11` (`monthStringSchema` in `packages/shared/src/api/billing.ts`).
4. **Calendar days, not milliseconds.** Proration and grace periods count whole days. `prorationFactor` in `packages/domain/src/billing/index.ts` takes the number of days in the month from `new Date(Date.UTC(year, month, 0)).getUTCDate()`, so February has 29 days in a leap year. The `packages/domain` code has no clock at all: callers pass date strings in.
5. **Cron in Dhaka time.** `startWorker` in `apps/worker/src/boot.ts` registers every job with `{ timezone: 'Asia/Dhaka' }` (see [Background jobs](./background-jobs.md)).
6. **Bill day limits.** A building's `bill_day` and `due_day` are 1 to 28 (a check constraint), so "the 31st" never exists and no month is ever too short for it.

## Diagram

```mermaid
flowchart LR
    A["Server clock (UTC in Docker)"] --> B["Intl.DateTimeFormat timeZone Asia/Dhaka"]
    B --> C["Dhaka calendar day YYYY-MM-DD"]
    C --> D{"day of month = building.bill_day?"}
    D -- yes --> E["generateBills makes drafts for this month"]
    D -- no --> F["skip this building today"]
    C --> G{"today after due_date + grace_days?"}
    G -- yes --> H["applyLateFees adds one late-fee line"]
    G -- no --> I["no late fee yet"]
```

## Gotchas

1. **Never use `new Date().getDate()`** (or `getMonth()`, `toISOString().slice(0, 10)`):
   Node.js `new Date().getDate()` evaluates the day in the server's local OS time zone (often UTC in Docker). If run at 11:30 PM UTC on the 31st of the month, `getDate()` returns 31, while in Dhaka it is already 05:30 AM on the 1st of the new month!
2. **Leap year calculation**:
   Always compute days in February using calendar logic:
   `new Date(Date.UTC(year, month, 0)).getUTCDate()`.
   Hardcoding 28 days causes proration errors in leap years.
3. **Date parsing without timezones**:
   Constructing dates with `new Date('2026-11-01')` parses as UTC midnight in ECMAScript, but `new Date('2026/11/01')` parses as local time. Always pass explicit ISO strings or use date-part extraction to avoid one-day shifts.

## Where in code

- `apps/api/src/lib/clock.ts`: `Clock`, `clock`, `getDhakaDateString`; `packages/shared/src/clock.ts`: `setSharedNow`, `sharedNow`.
- `apps/worker/src/jobs/generateBills.ts`: `getDhakaDate`; `apps/worker/src/jobs/applyLateFees.ts`: overdue check against `todayStr`; `apps/worker/src/jobs/retention.ts`: `subtractCalendarDays` (365-day rule in Dhaka days).
- `packages/domain/src/billing/index.ts`: `prorationFactor`, `computeLateFee` (calendar-day maths on date strings).
- `apps/web/src/lib/dates.ts`, `apps/web/src/lib/format.ts`: Dhaka formatting in the browser.
- Tests: `packages/domain/src/billing/billing.test.ts` (leap-year February), `apps/worker/src/jobs/billingJobs.test.ts` (`getDhakaDate`).

## Self-check

<details>
<summary>1. Why must background cron jobs specify <code>{ timezone: 'Asia/Dhaka' }</code>?</summary>
Without an explicit time zone, <code>node-cron</code> uses the system clock of the host machine (which defaults to UTC in cloud containers). A job configured for <code>00:10</code> would run at 06:10 AM in Dhaka instead of right after midnight.
</details>

<details>
<summary>2. How many days does February have in year 2028 in the domain engine?</summary>
29 days (2028 is a leap year divisible by 4). The proration factor for a lease starting Feb 15, 2028 evaluates to <code>15 / 29</code>.
</details>

<details>
<summary>3. Why is a billing month a calendar value (the API says <code>2026-11</code>, the database stores the first day of that month) and not a timestamp?</summary>
A billing month is a calendar period, not an instant in time. Using a date eliminates any time zone ambiguity or drift that occurs when serializing date-time objects across different database and client locales.
</details>

<details>
<summary>4. A building's bill day is 31. What happens?</summary>
It cannot be set: <code>bill_day</code> and <code>due_day</code> are limited to 1 to 28 by the Zod schema and by a database check constraint, so every month has that day and the job never has to guess for April or February.
</details>

<details>
<summary>5. The server clock says 23:30 UTC on 31 October. Is it already 1 November for the bill job?</summary>
Yes in Dhaka: 23:30 UTC is 05:30 on 1 November in Dhaka. <code>getDhakaDate</code> formats the instant with <code>timeZone: 'Asia/Dhaka'</code>, so <code>dayOfMonth</code> is 1 and buildings with <code>bill_day = 1</code> get their drafts. <code>new Date().getDate()</code> in a UTC container would say 31.
</details>
