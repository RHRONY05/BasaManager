# Move-out & settlement

> Giving notice, previewing the Rule 7 settlement, ending a lease with its final prorated bill, the deposit ledger entries, the settlement PDF and the realtime clean-up. Written in task V15 (story T3) from the merged code and its tests. If this page and the code disagree, the code wins: fix the page. The screens are `/l/leases/:id` (landlord) and `/t/lease` (tenant) per `.agent/06-UI.md`; this page describes what the API, the domain package and the worker do.

## 1. What it does

A tenant is leaving. Move-out turns that into three small steps. Someone **gives notice** (the landlord, or a tenant of the lease): the lease goes from `active` to `notice` and remembers the planned last day. The landlord can then **preview the settlement** for any move-out date: the final month is billed only for the days lived, every unpaid bill is added up, and the deposit and any credit are set against them. The preview writes nothing. When the landlord confirms, **end the lease** does everything in one database transaction: it issues the final bill (or, if that month was already billed, adds "Move-out proration" lines to it), writes the deposit ledger entries, **pays the open bills from the applied deposit and any credit, oldest first**, stores the settlement on the lease, removes the tenants' access and queues a settlement PDF and an email. Afterwards the bills still open add up to exactly what the tenant owes.

Story **T3** from `.agent/01-PRODUCT.md`: a tenant gives notice, the landlord settles, the deposit is returned or the dues are recorded. Billing rule: **Rule 7** in `.agent/07-BILLING.md`, composed with the proration of Rule 2b.

## 2. Explain it in 2 minutes

> "When a tenant leaves, the landlord needs one honest number: who owes whom. In BasaManager that is Rule 7: the deposit, minus everything the tenant still owes, plus any credit. If it is positive the landlord refunds the tenant; if it is negative the tenant still owes money.
>
> The flow has three steps. First, notice. Either side can give notice with a move-out date, and the lease moves to a `notice` state. It still counts as a live lease, so nobody can start a second lease on that flat in the meantime.
>
> Second, the preview. The landlord picks the real last day and the app shows the full breakdown without saving anything: the rent and fixed charges for the final month, cut down to the days actually lived; electricity from the last meter reading, never prorated; the unpaid bills from earlier months; the deposit held. For example, a ৳24,000 deposit, ৳2,000 unpaid from January and a final February bill of ৳5,357 gives a refund of ৳16,643.
>
> Third, end the lease. One transaction creates the final bill, records how much deposit was applied to the dues and how much was refunded, stores the whole calculation on the lease, removes the tenant's membership, and queues the PDF and the email. If anything fails, none of it is kept. Only after the commit does the server throw the former tenant's open browser tabs out of the building's live channels, so they stop hearing the neighbours' notices and repair updates.
>
> The money maths lives in one pure function with no database and no clock, so it is tested with plain numbers. The database code only gathers the inputs and writes the result."

## 3. Level 0 diagram

![Move-out and settlement, level 0](../diagrams/move-out/l0-move-out.svg)

Two kinds of people start it: the landlord (notice, preview, end) and a tenant of the lease (notice only). The move-out service turns that into a prorated final bill and deposit ledger entries (rows in Postgres), a settlement PDF rendered later by the worker, and a notice email. Data in: the move-out date, an optional move-out meter reading. Data out: the settlement numbers, the new lease status and a PDF the landlord can download.

### Screens

![Landlord lease detail with Give notice and End lease](/screenshots/move-out/lease-detail-actions-1440.png)

![End lease dialog with the settlement breakdown](/screenshots/move-out/end-lease-settlement-1440.png)

![End lease dialog at 360 px (phone)](/screenshots/move-out/end-lease-settlement-360.png)

![End lease dialog where lease credit is paid back: the "Credit refunded" row](/screenshots/move-out/end-lease-credit-refunded-1440.png)

![Ended lease with the settlement PDF link](/screenshots/move-out/lease-ended-settlement-pdf-1440.png)

## 4. Level 1 diagram

![Move-out and settlement, level 1](../diagrams/move-out/l1-move-out.svg)

1. **Routes**: [`leases.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/leases/leases.routes.ts) has three move-out routes. The Zod schemas validate the body or the query before the controller runs. The routes deliberately do **not** use `requireRole('landlord')` for these three: the service checks the role _after_ the lease lookup, so a landlord of another organisation gets 404 and not a 403 that reveals the lease exists.
2. **MoveOutService** ([`moveout.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/leases/moveout.service.ts)): `giveNotice`, `previewSettlement` and `endLease`. Preview and end share one read-only planner, `buildPlan`, so the numbers the landlord confirms are the numbers that get written.
3. **`packages/domain`**: `computeMoveOutSettlement` is pure. Integer poisha in, integer poisha out, no clock and no database.
4. **Postgres**: leases, bills and bill lines, the deposit ledger, files, the outbox. Reads and writes happen inside one `$tx` with row-level security on.
5. **Worker**: `renderStatements` picks up the `pdf.render` outbox row, renders the settlement PDF and tells the browser it is ready; `deliverOutbox` sends the `lease.ended` notification and email.
6. **Socket.io rooms**: after the commit, `leaveBuildingRooms` and `leaveOrgRoom` remove the former tenant's open sockets from rooms they may no longer be in (issue #40).

## 5. Level 2 diagram

![Move-out and settlement, level 2: endLease](../diagrams/move-out/l2-end-lease-transaction.svg)

`endLease` in order, inside one transaction:

1. **Lock and check.** `lockLease` runs `SELECT ... FOR UPDATE` on the lease row (a lease from another organisation is not found: 404), then `requireLandlord` (403 for a caretaker or tenant).
2. **`buildPlan`** reads the deposit ledger, the credit ledger and every bill of the lease, and calls the Rule 7 function. It refuses a lease that is not `active` or `notice` (409) and a bad meter reading (400).
3. **Final bill** (`writeFinalBill`). If the move-out month has no bill, a new one is created `issued` (a unique-key race with the bill generator retries the whole transaction once, which then rewrites the new draft). If it has a `draft`, the draft is rewritten in place and issued (same bill id). If it was already **issued, partially paid or paid**, no second bill is made: `Move-out proration: Rent` / `Move-out proration: <charge>` adjustment lines (prorated − billed, only negative) and, on a submeter unit, a move-out electricity line are added and the total recomputed. Money paid above the new total moves to lease credit (`overpayment` with the bill id). A bill pushed below zero by a discount gets a balancing line to 0 and the rest becomes credit the same way.
4. **Deposit ledger.** `applied_to_dues = max(0, min(deposit held, total dues))` and `refunded = deposit held - applied`. Entries are only written when the amount is above zero. Nothing is ever edited.
   4b. **Settle the bills.** The applied deposit becomes lease credit (`credit_entries` `overpayment`, note "deposit applied at move-out"); `applyLeaseCreditToBills` then applies all lease credit to the open bills oldest period first (`applied` rows, `paid_poisha` and status), the same allocation payments use. Credit still left was refunded with the settlement (`creditRefundedPoisha`), so a `reversed` row (note "credit refunded at move-out") takes it off the ledger.
5. **PDF placeholder.** A `files` row with `kind = 'settlement_pdf'` and size 0; the worker fills it in later.
6. **Lease row.** Status `ended` or `ended_with_dues`, the move-out date as `end_date`, `move_out_reading`, and the whole settlement as `settlement_json` (plus the file id).
7. **Tenants.** Each tenant's membership becomes `removed` unless they have another live lease in the same organisation.
8. **Outbox rows.** `lease.ended` and a `pdf.render` row (`kind: 'settlement'`), written in the same transaction, so there is never an ended lease without its email and PDF job, and never the reverse.

After the commit: the realtime clean-up. It is outside the transaction on purpose, so a rolled-back end never throws anyone out of their rooms. A failure there (Redis down) is logged as a warning and the response is still 200: the lease is already ended.

## 6. Sequence diagrams

### 6.1 Give notice, preview, end, PDF

```mermaid
sequenceDiagram
  autonumber
  participant T as Tenant or landlord
  participant L as Landlord browser
  participant R as leases.routes (validate)
  participant S as MoveOutService
  participant D as computeMoveOutSettlement
  participant DB as Postgres (RLS)
  participant W as Worker
  participant IO as Socket.io rooms

  T->>R: POST /api/leases/:id/notice {moveOutDate}
  R->>S: giveNotice(ctx, leaseId, input)
  S->>DB: BEGIN, SELECT ... FOR UPDATE lease
  S->>DB: UPDATE lease SET status notice, notice_date today (Dhaka), end_date moveOutDate
  S-->>T: 200 {status: notice}

  L->>R: GET /api/leases/:id/settlement-preview?moveOutDate=
  R->>S: previewSettlement (landlord only)
  S->>DB: read deposit, credit, bills (writes nothing)
  S->>D: Rule 7 + Rule 2b maths
  D-->>S: final bill lines, dues, settlement
  S-->>L: 200 settlement numbers

  L->>R: POST /api/leases/:id/end {moveOutDate, moveOutReading?}
  R->>S: endLease(ctx, leaseId, input)
  S->>DB: BEGIN, lock lease, buildPlan, bill, deposit rows, file row, lease row, tenants removed, outbox x2
  S->>DB: COMMIT
  S->>IO: leaveBuildingRooms, leaveOrgRoom (after commit)
  S-->>L: 200 {status ended, settlement}

  W->>DB: claim pdf.render (kind settlement)
  W->>DB: read settlement_json, render HTML, PDF to storage
  W-->>L: file:ready (socket)
  L->>R: GET /api/files/:id/url (signed link)
```

### 6.2 The failure path: bad reading, or two landlords at once

```mermaid
sequenceDiagram
  autonumber
  participant A as Landlord A
  participant B as Landlord B (second tab)
  participant S as MoveOutService
  participant DB as Postgres

  A->>S: POST /end
  B->>S: POST /end
  S->>DB: A: SELECT ... FOR UPDATE lease (wins the lock)
  S->>DB: B: waits on the same row lock
  S->>DB: A: writes everything, COMMIT (lease is now ended)
  S->>DB: B: lock released, buildPlan sees status ended
  S-->>B: 409 CONFLICT "Only an active lease, or one on notice, can be settled"
  Note over S,DB: A bad moveOutReading (lower than the previous one) throws 400 inside buildPlan: the transaction rolls back, bills, deposit rows and the lease are untouched
```

## 7. Code walk

In execution order for `POST /api/leases/:id/end`.

1. [`apps/api/src/modules/leases/leases.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/leases/leases.routes.ts): `router.post('/:id/end', validate({ params, body: endLeaseSchema }), controller.endLease)`. The sibling routes are `POST /:id/notice` and `GET /:id/settlement-preview`.
2. `packages/shared/src/api/leases.ts`: `giveNoticeSchema`, `settlementPreviewQuerySchema`, `endLeaseSchema` share `moveOutCalendarDateSchema`: `YYYY-MM-DD` **and** a real calendar date (30 February is refused). The same file defines the `LeaseSettlement` shape returned by preview and end.
3. `apps/api/src/modules/leases/leases.controller.ts`: hands `req.tenantCtx` to `MoveOutService` and wraps the answer in the standard envelope.
4. `MoveOutService.giveNotice`: locks the lease, accepts a landlord or a tenant who is on this lease (another tenant gets 404), refuses a past date (400), a date before the lease started (400) and a lease that is not `active` (409). Sets `status = 'notice'`, `notice_date = today in Asia/Dhaka`, `end_date = moveOutDate`.
5. `MoveOutService.previewSettlement`: lease lookup first (404), then the landlord check (403), then `buildPlan`. Returns the settlement and writes nothing.
6. `MoveOutService.endLease`: runs `endInTx` in one `$tx` (and once more if the final-bill insert hit `P2002`): `lockLease`, `requireLandlord`, `buildPlan`, `writeFinalBill`, deposit rows, then the settling of the bills and steps 5 to 8 of the Level 2 list above. The realtime calls follow in a `try/catch`.
7. `MoveOutService.buildPlan`: refuses a lease that is not `active`/`notice` (409), a lease with money in flight (409 "Resolve pending payment claims and online payments first": a `pending_claim` payment or an `initiated` SSLCommerz intent, which would otherwise land after the settlement as credit nobody sees), a lease with a `draft` bill of an earlier month (409), a `moveOutDate` before the lease start, in a month after the current Dhaka month, or in a month before the lease's latest bill (400 `moveOutDate`). Derives `depositHeld` (received minus applied minus refunded), `credit` (sum of credit entries, never below 0), the unpaid bills **other than the move-out month's** (`issued` or `partially_paid`, balance = total - paid), and picks the mode for the month's bill: `create`, `rewrite` (draft), `adjust` (issued/partially paid/paid) or `none` (void). For a **submeter** unit `moveOutReading` is required in every mode; the previous reading is `resolvePreviousReading` before the month (create/rewrite) or up to and including the month (adjust, because the issued bill already billed up to that month's reading). Adjustment lines already on a draft are kept. Then one formula for every mode: `totalDues = unpaid + final bill balance`, `credit' = credit + excess`, `settlement = deposit − totalDues + credit'` (`computeSettlement`), and the deposit split (`depositSplit`).
8. [`packages/domain/src/billing/index.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/domain/src/billing/index.ts): `computeMoveOutSettlement` prorates rent and every fixed charge with `prorate` (whole taka), adds electricity unprorated, then calls `computeSettlement` with the unpaid bills plus the final bill total. `refundPoisha = max(settlement, 0)`, `amountOwedPoisha = max(-settlement, 0)`.
9. `MoveOutService.rewriteDraft`: the API role cannot delete `bill_lines`, so a draft's lines are updated in place, missing ones are added and leftovers are zeroed.
   9b. [`apps/api/src/modules/payments/allocation.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/payments/allocation.ts): `insertCreditEntry` (a ledger row with `created_at = clock_timestamp()` so rows of one transaction keep their order), `applyLeaseCreditToBills` (Rule 5 for credit, via the domain `allocatePayment`), `closeClearedEndedLease`, called after every payment allocation **and** at the end of `addAdjustment`, `waiveLateFee` and `voidBill` (same transaction, under the lease lock): an `ended_with_dues` lease whose bills are all settled becomes `ended`; and `paymentBlockedReason` / `assertLeaseAcceptsPayment`, which refuse money on an `ended` lease and more than the open dues on an `ended_with_dues` one (used by `recordPayment`, `confirmPayment` and the SSLCommerz confirmation).
10. `apps/api/src/realtime/emit.ts`: `leaveBuildingRooms(userId, [buildingId], requestIds)` and `leaveOrgRoom(userId, orgId)` run after `$tx` returns. A user who still has another live lease in the same building keeps that building's rooms.
11. [`apps/worker/src/jobs/renderStatements.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/renderStatements.ts): claims `pdf.render` rows whose payload kind is `settlement`, skips suspended organisations, parses `leases.settlement_json`, and calls `renderSettlementHtml` from `apps/worker/src/pdf/settlement.template.ts`. Puppeteer turns the HTML into the PDF, it is stored, and `file:ready` is emitted.
12. `apps/worker/src/jobs/deliverOutbox.ts` handles `lease.ended`: in-app notification and email to the tenants of the lease, link `/account` (the former tenant's membership is removed, so `/t/lease` would not open). The PDF uses the stored `depositAppliedPoisha` / `depositRefundedPoisha`.
13. `apps/worker/src/jobs/applyLateFees.ts` and `issueReminders.ts` skip bills of `ended` / `ended_with_dues` leases: no automatic charges or reminders after move-out.

## 8. Where the data lives

| Data                                                  | Store                                                                                                    | Who can read / write                                                | Protection                                                            |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Status, notice date, planned end date                 | `leases.status`, `leases.notice_date`, `leases.end_date`                                                 | Landlord, assigned caretaker (read), the tenant of the lease (read) | RLS by `org_id`; written only by `MoveOutService` under a row lock    |
| Move-out meter reading                                | `leases.move_out_reading`                                                                                | Same as the lease                                                   | Written once by `endLease`                                            |
| The settlement (all numbers + lines)                  | `leases.settlement_json` (JSON, plus the PDF `fileId`)                                                   | Same as the lease; the worker reads it to render the PDF            | Never recomputed later: the PDF always matches what was confirmed     |
| Final bill and its lines                              | `bills`, `bill_lines` (month of the move-out date)                                                       | Landlord, caretaker of the building, the tenant of the lease        | RLS; lines are history (no delete grant)                              |
| Deposit applied / refunded                            | `deposit_entries` (`applied_to_dues`, `refunded`)                                                        | Landlord (write via the service), tenant and caretaker read         | Append-only ledger, no update or delete                               |
| Deposit turned into credit, credit applied / refunded | `credit_entries` (`overpayment` / `applied` / `reversed`, with a `note`)                                 | Written by the end transaction; read for the lease's credit         | Append-only ledger, no delete grant                                   |
| Settlement PDF                                        | `files` row (`kind = 'settlement_pdf'`) + object `basamanager/<env>/org/<orgId>/settlement_pdf/<fileId>` | Landlord (signed URL after a permission check)                      | `type: authenticated`, expiring 5-minute signed URL                   |
| Notification and PDF job                              | `outbox` rows `lease.ended`, `pdf.render`                                                                | Only the worker (`bm_app` may insert, nothing else)                 | Written in the same transaction as the end                            |
| Former tenant's access                                | `memberships.status = 'removed'`                                                                         | The user can still sign in and see history read-only                | Checked by the membership middleware                                  |
| Open sockets                                          | Socket.io rooms (Redis adapter)                                                                          | Server only                                                         | `leaveBuildingRooms` / `leaveOrgRoom`; `canJoinRoom` refuses a rejoin |

## 9. Data lifecycle

```
active ──[give notice]──> notice ──[end lease]──> ended           (settlement >= 0)
   │                                         └──> ended_with_dues  (settlement < 0)
   └─────────[end lease, no notice needed]──────────┘
```

- **Create / update.** Notice sets `status`, `notice_date` (today in Asia/Dhaka, so a notice made at 18:00 UTC or later counts as the next Dhaka day) and `end_date`. A second notice on a lease already on notice is a 409: it never silently overwrites the first date. Ending an `active` lease directly (no notice) is allowed; the landlord's date becomes `end_date`.
- **While on notice** the lease is still live: it is billed exactly like an active lease (`runGeneration` and the worker's `generateBills` take `active` and `notice` leases; the last month is prorated to `end_date`), meter readings of its unit update its draft using its own reading chain, late fees and reminders keep running, the tenant keeps access, and the unit cannot get a second lease.
- **End.** Ledger rows, bills and the lease JSON are written once. History tables have no delete grant, so a mistake is corrected with new entries (a void, an adjustment), never by editing.
- **After the end.** The unit is free for a new lease (`frees the unit` test). Tenants' memberships become `removed` (kept as history; they sign in read-only), unless they have another live lease in the organisation.
- **Bills at the end.** The deposit and credit have already paid the oldest bills, so the open balance of the lease's bills equals `amountOwedPoisha`. An issued move-out month carries its "Move-out proration" lines for good.
- **`ended_with_dues`.** The tenant owed more than the deposit. The landlord records the payment by hand (`POST /api/payments`, accepted up to the open dues; more is a 409); it is allocated oldest first and, when the open balance reaches 0, the lease becomes `ended` in the same transaction. Forgiving the rest with a negative adjustment, a late-fee waiver or a void of the unpaid bill closes it the same way.
- **`ended`.** The settlement is final: staff cannot record or confirm a payment on it (409; a stray claim is rejected and the money handled by hand). An SSLCommerz payment that still arrives is not recorded: the intent is marked `flagged` and the landlord gets a "Online payment received after move-out" notification (in-app + email, link to the lease) telling them to refund it in SSLCommerz. No late fee and no reminder is ever generated for an ended lease; dashboards keep counting what is still owed.
- **Documents.** The lease's documents stay for **365 days** after `end_date`, then the retention job deletes them. See [Data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md).
- **Account deletion** of a former tenant later anonymises their user row; the bills and the settlement stay for the landlord. See [Auth & accounts](auth.md) section 9.

Matches `.agent/03-DATABASE.md` "Lifecycle & deletion" (Lease ends, Tenant removed from org).

## 10. Edge cases & failure modes

| Case                                                                   | What happens                                                                                                                                          | Where handled                                    | Test proving it                                                                                            |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Rule 7 example: deposit 24,000, unpaid 2,000, final bill 5,357         | Refund 16,643, lease `ended`                                                                                                                          | `computeMoveOutSettlement`                       | `packages/domain/src/billing/moveOut.test.ts` "Example 7"; `settlement.int.test.ts` "Example 7 end to end" |
| Two landlords (or two tabs) end the same lease at once                 | The row lock makes them take turns: one 200, one 409, everything written once                                                                         | `lockLease` (`FOR UPDATE`)                       | `settlement.int.test.ts` "two concurrent ends: one 200, one 409"                                           |
| Two concurrent notices                                                 | Exactly one 200, the other 409, one stored date                                                                                                       | `giveNotice` under the lease lock                | `notice.int.test.ts` "two concurrent notices"                                                              |
| Something fails halfway (bad meter reading)                            | Whole transaction rolls back: bills, deposit rows and lease unchanged                                                                                 | `$tx` rollback, `buildPlan` validation           | `settlement.int.test.ts` "a failure rolls everything back"                                                 |
| Dues bigger than the deposit                                           | `ended_with_dues`, whole deposit applied, nothing refunded, `amountOwedPoisha` set                                                                    | `computeSettlement`, deposit rows                | `settlement.int.test.ts` "dues larger than the deposit"; `moveOut.test.ts` "dues larger than the deposit"  |
| Exactly zero                                                           | Outcome `even`, lease `ended`, no refund, nothing owed                                                                                                | `computeSettlement`                              | `moveOut.test.ts` "exactly zero: even"                                                                     |
| Move-out on the last day of the month, leap February, day 1            | Last day bills the full month; 10 Feb 2028 is 10/29; day 1 is exactly one day (1/30)                                                                  | `prorationFactor`, `prorate`                     | `moveOut.test.ts` "last day", "leap February", "day 1"                                                     |
| Move-in and move-out in the same month                                 | Only the days lived are billed (18 to 25 November = 8/30)                                                                                             | `moveInDate` passed to the domain                | `moveOut.test.ts` "move-in and move-out in the same month"                                                 |
| Electricity on a submeter unit                                         | Reading required (400 without one, 400 if lower than the previous); added as-is, never prorated                                                       | `buildPlan`, `electricityCharge`                 | `settlement.int.test.ts` "electricity (submeter unit)"                                                     |
| Move-out month already has an issued bill                              | No second bill: "Move-out proration" lines bring it to the prorated amount; it is the `finalBill`, not an earlier due                                 | `buildPlan` (mode `adjust`), `writeFinalBill`    | `review1.int.test.ts` "decision 3"; `settlement.int.test.ts` "adjusted in place"                           |
| That issued month was already paid                                     | Paid lowered to the new total, the excess becomes credit and is refunded                                                                              | `buildPlan`, `insertCreditEntry`                 | `review1.int.test.ts` "an issued and PAID bill"                                                            |
| Deposit smaller than the dues                                          | Deposit pays the oldest bills; the rest stays open = amount owed; `ended_with_dues`                                                                   | `applyLeaseCreditToBills`                        | `review1.int.test.ts` "decision 2"                                                                         |
| A later payment clears an `ended_with_dues` lease                      | Lease becomes `ended`; a partial payment leaves it                                                                                                    | `closeClearedEndedLease`                         | `review1.int.test.ts` "a later payment that clears ..."                                                    |
| Late fees / reminders after move-out                                   | None for `ended` / `ended_with_dues` leases                                                                                                           | worker job filters                               | `review1.int.test.ts` "no automatic charges after move-out"                                                |
| Move-out date in a later month, or before the latest bill              | 400 `moveOutDate`, nothing written                                                                                                                    | `buildPlan`                                      | `review1.int.test.ts` "decision 4"                                                                         |
| Draft discount bigger than the prorated bill                           | Bill total 0 (balancing line), the rest is credit; deposit applied 0, refunded in full                                                                | `buildPlan`, `depositSplit`                      | `review1.int.test.ts` "decision 7 / 8"                                                                     |
| Bill generator creates the month's bill during the end                 | Unique-key clash (`P2002`): the transaction is retried once as a rewrite                                                                              | `endLease` / `FinalBillRace`                     | `moveout.service.test.ts` "P2002 re-plans once"                                                            |
| Redis down after the commit                                            | Logged warning, response 200                                                                                                                          | `endLease` try/catch                             | `moveout.service.test.ts` "a realtime failure after the commit"                                            |
| A draft bill of an earlier month is still open                         | 409 "Issue or void the draft bills of earlier months first", shown inline in the dialog; nothing written                                              | `buildPlan`                                      | `review2.int.test.ts` "a draft of an earlier month blocks preview and end"                                 |
| A payment claim is pending, or an online payment is in flight          | Preview and end → 409 "Resolve pending payment claims and online payments first"; confirm/reject the claim (an abandoned checkout expires after 24 h) | `buildPlan`                                      | `goal5-payments-after-end.int.test.ts` "ending a lease with money in flight"                               |
| A claim confirmed, or a payment recorded, on an `ended` lease          | 409; nothing written, the claim stays pending                                                                                                         | `assertLeaseAcceptsPayment`                      | `goal5-payments-after-end.int.test.ts` "money arriving on an ended lease"                                  |
| A payment above the open dues of an `ended_with_dues` lease            | 409, nothing written; exactly the dues → `ended`, no credit                                                                                           | `assertLeaseAcceptsPayment`                      | `goal5-payments-after-end.int.test.ts` "ended_with_dues"                                                   |
| SSLCommerz IPN after move-out                                          | No payment, no credit; intent `flagged`; one `payment.flagged` notification to the landlord ("refund it in SSLCommerz")                               | `SslcommerzService.confirmIntentAndAllocate`     | `goal5-ipn-flagged.int.test.ts`                                                                            |
| Dues of an `ended_with_dues` lease forgiven (adjustment, waiver, void) | Lease becomes `ended` once nothing is open                                                                                                            | `closeClearedEndedLease` in the billing service  | `goal5-ended-dues-clearing.int.test.ts`                                                                    |
| A lease on notice at bill day, or its meter reading                    | Billed like an active lease (prorated in its last month); the reading uses its move-in reading and updates its draft                                  | `runGeneration`, `enterReading`, `getReadings`   | `goal5-notice-billing.int.test.ts`                                                                         |
| Voiding a payment after move-out                                       | 409 "Payments of an ended lease can't be voided; record an adjustment instead"                                                                        | `PaymentsService.voidPayment`                    | `review2.int.test.ts` "cannot be voided (409)"                                                             |
| A lease charge renamed since the issued move-out bill                  | Matched to an unmatched `fixed_charge` line of the same amount; no match: skipped and a warning is shown in the dialog                                | `buildPlan` (mode `adjust`)                      | `moveout.service.test.ts` "a renamed charge matches ..."; `review2.int.test.ts` "skipped with a warning"   |
| Lease credit is part of the refund                                     | `creditRefundedPoisha` = refund − deposit refunded; "Credit refunded" row in the dialog and the PDF                                                   | `buildPlan`, `SettlementBreakdown`, PDF template | `review2.int.test.ts` "creditRefundedPoisha"; `SettlementBreakdown.test.tsx`                               |
| Move-out month has a draft bill                                        | Draft rewritten prorated and issued, same bill id                                                                                                     | `rewriteDraft`                                   | `settlement.int.test.ts` "an existing draft ... is rewritten"                                              |
| Lease already ended, or still pending                                  | 409 CONFLICT, nothing written                                                                                                                         | `buildPlan` status check                         | `settlement.int.test.ts` "409 CONFLICT for an already ended lease and a pending lease"                     |
| Caretaker or tenant tries to preview or end                            | 403 FORBIDDEN                                                                                                                                         | `requireLandlord`                                | `settlement.int.test.ts` "landlord only"                                                                   |
| Another organisation's landlord or tenant, unknown lease id            | 404 (not 403): the lease's existence is not revealed; 401 without a session                                                                           | lookup before role check                         | `settlement.int.test.ts` "landlord only", `notice.int.test.ts` "landlord of another org gets 404"          |
| A tenant of a different lease gives notice                             | 404 and nothing changes                                                                                                                               | `giveNotice` lease-tenant check                  | `notice.int.test.ts` "a tenant of another lease gets 404"                                                  |
| Notice late in the evening (after 18:00 UTC)                           | Counts as the next day in Asia/Dhaka                                                                                                                  | `getDhakaDateString(clock.now())`                | `notice.int.test.ts` "notice made after 18:00 UTC counts as the next Dhaka calendar day"                   |
| Former tenant's browser tab still open                                 | Leaves `building:<id>` and its request rooms; neighbours and staff stay; cannot rejoin                                                                | `leaveBuildingRooms`, `canJoinRoom`              | `apps/api/test/move-out/realtime.int.test.ts` "former tenant sockets leave ..."                            |
| Tenant with another live lease in a different building                 | Keeps that building's room only                                                                                                                       | `leaveBuildingUserIds` filter                    | `realtime.int.test.ts` "a tenant who still has a live lease in another building"                           |
| End is rejected (409)                                                  | No room changes: the realtime step only runs after a successful commit                                                                                | order in `endLease`                              | `realtime.int.test.ts` "a rejected end (409) leaves the tenant sockets in their rooms"                     |
| Tenant with another live lease in the organisation                     | Membership stays active                                                                                                                               | `endLease` step 5                                | `settlement.int.test.ts` "tenants lose their membership ... a tenant with another live lease keeps it"     |
| Suspended organisation when the PDF job runs                           | The worker skips it: no PDF rendered                                                                                                                  | `renderStatements` org status check              | `apps/worker/src/jobs/renderStatements.test.ts` "skips suspended orgs without rendering PDF"               |
| Invalid money in the domain function                                   | `VALIDATION_FAILED` for negatives or non-integers; date outside the period month                                                                      | `assertPoisha`                                   | `moveOut.test.ts` "VALIDATION_FAILED ..."                                                                  |

## 11. Security

1. **Role and tenant isolation.** Preview and end are landlord-only, and the role check runs after the lease lookup, so cross-organisation probing sees only 404. RLS enforces `org_id` a second time in Postgres.
2. **A tenant may only give notice on their own lease.** The check is a `lease_tenants` lookup joined to the caller's membership.
3. **Concurrency.** The lease row lock is the first lock taken, matching the lock order used elsewhere (lease, then bills), so no deadlocks between a payment and a move-out.
4. **No client-side money.** The browser sends only a date (and a reading). Every amount is computed on the server from the ledgers.
5. **The PDF is private.** The file is `type: authenticated`; the only way to get it is an expiring signed URL after a permission check.
6. **No access after leaving.** Membership is removed in the same transaction, and open sockets are removed from the rooms after the commit; `canJoinRoom` refuses a rejoin.
7. **Append-only history.** `deposit_entries` and `bill_lines` have no delete grant, so a bug or an attacker cannot erase the evidence.

## 12. Concepts used

- [Money & rounding](../concepts/money-and-rounding.md) (integer poisha, whole-taka proration)
- [Dates & time zones](../concepts/dates-and-timezones.md) (notice date and move-out date in Asia/Dhaka)
- [Transactions & locking](../concepts/transactions-and-locking.md) (`SELECT ... FOR UPDATE`, all-or-nothing end)
- [Notification pipeline (outbox)](../concepts/notification-pipeline-outbox.md) (the `lease.ended` and `pdf.render` rows)
- [Real-time with Socket.io](../concepts/realtime-socketio.md) (rooms, why access must be removed actively)
- [PDF generation](../concepts/pdf-generation.md)
- [Multi-tenancy & row-level security](../concepts/multi-tenancy-and-rls.md)
- [Data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md) (**new to you**: what is kept, anonymised or deleted)

## 13. Tests

| Layer       | Files                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | `packages/domain/src/billing/moveOut.test.ts` (Rule 7 + proration, every boundary), `apps/api/src/modules/leases/moveout.service.test.ts` (planner modes and the end transaction with a mocked Tx), `apps/api/src/realtime/emit.test.ts` (`leaveBuildingRooms`), `apps/worker/src/pdf/settlement.template.test.ts`, `apps/worker/src/jobs/renderStatements.test.ts` (settlement kind) |
| Integration | `apps/api/test/move-out/notice.int.test.ts`, `apps/api/test/move-out/settlement.int.test.ts`, `apps/api/test/move-out/realtime.int.test.ts`, `apps/api/test/move-out/review1.int.test.ts` (bills settled at the end, issued month, date bounds, deposit split) (real Postgres, Redis and sockets; shared setup in `apps/api/test/move-out/fixture.ts`)                                |

From the repo root: `pnpm test` (unit, includes the domain package) and `pnpm test:int` (needs the dev containers); one file: `pnpm test packages/domain/src/billing/moveOut.test.ts`. The end-to-end spec for the screens is written with the web part of V15.

## 14. Try it yourself

1. Start the stack (`pnpm dev`) and sign in as the seeded landlord. Open a building, then an active lease at `/l/leases/:id`. The "Give notice" and "End lease" actions follow `.agent/06-UI.md`; if the screens are not in your build yet, call the API directly with the browser's cookies.
2. Preview: `GET /api/leases/<id>/settlement-preview?moveOutDate=2027-02-10`. Change the date and watch the final bill follow the days lived.
3. End the lease and open Mailpit (`http://localhost:8026`) for the `lease.ended` email. Run the worker so the settlement PDF is rendered, then fetch `GET /api/files/<fileId>/url`.
4. **Break it:** in `computeMoveOutSettlement` change `prorate(...)` for the rent line to the unprorated amount and run `pnpm test packages/domain/src/billing/moveOut.test.ts`: "Example 7" fails because the final bill is 15,000 instead of 5,357. Revert it.

## 15. Self-check

<details>
<summary>1. A tenant paid a ৳24,000 deposit, owes ৳2,000 from January and moves out on 10 February with rent ৳15,000. What is the refund?</summary>
The final bill is 15,000 x 10/28 = 5,357 (whole taka). Dues are 2,000 + 5,357 = 7,357. Settlement is 24,000 - 7,357 = 16,643, a refund. The deposit ledger gets `applied_to_dues` 7,357 and `refunded` 16,643.
</details>

<details>
<summary>2. Why does preview write nothing but end write eight things, and how do we know they agree?</summary>
Both call the same private `buildPlan`, which only reads. `endLease` then persists exactly the plan it computed, in the same transaction that holds the lease lock. The "Example 7" integration tests check preview and end return the same numbers.
</details>

<details>
<summary>3. What happens if two landlords press "End lease" at the same moment?</summary>
Both start a transaction; the first takes `SELECT ... FOR UPDATE` on the lease row, the second waits. After the first commits, the second sees an ended lease and gets 409 CONFLICT. Nothing is written twice (`two concurrent ends`).
</details>

<details>
<summary>4. What happens if the move-out meter reading is lower than the previous reading?</summary>
`electricityCharge` throws a domain error, which `buildPlan` turns into 400 `VALIDATION_FAILED` on `moveOutReading`. The transaction rolls back, so the bill, the deposit entries and the lease are untouched.
</details>

<details>
<summary>5. Why is the realtime clean-up done after the transaction and not inside it?</summary>
A socket call cannot be rolled back. If the end failed after the sockets had left their rooms, a tenant who is still living there would stop receiving notices. So the rooms are only left after a successful commit (`a rejected end (409) leaves the tenant sockets in their rooms`).
</details>

<details>
<summary>6. Why does a landlord of another organisation get 404 and not 403?</summary>
A 403 would confirm the lease id exists. The service looks the lease up inside the caller's organisation first (RLS + `org_id`), so a foreign lease is simply not found.
</details>

<details>
<summary>7. What if the month of the move-out date already has an issued bill?</summary>
It is not billed a second time. `finalBill` in the settlement is `null` and the unpaid balance of that bill is one of the dues. If the month only has a `draft`, the draft is rewritten prorated and issued.
</details>

<details>
<summary>8. A former tenant keeps the app open on their phone. Do they still receive building notices?</summary>
No. `leaveBuildingRooms` removes their sockets from `building:&lt;id&gt;` and the lease's `request:&lt;id&gt;` rooms, and `canJoinRoom` refuses a rejoin because their lease is no longer `active` or `notice`. A tenant who still lives elsewhere in the same building keeps it.
</details>
