# 07 — Billing engine

All billing logic lives in pure functions in `packages/domain/src/billing/` (no DB, no clock, no I/O;
`today` and timezone are passed in). The API calls them inside DB transactions. Every rule below has
a worked example, and every example is a required unit test (`billing.test.ts`).

## Money and time
- Money is stored as **integer poisha** (`৳1 = 100`), type `int` / `bigint`. Never floats.
- Whenever a rule produces a fraction (proration, % late fee), round to the **nearest whole taka**
  (half up): `roundTaka(x) = Math.round(x / 100) * 100`.
- All dates are calendar dates in **Asia/Dhaka**. A "day" ends at 23:59:59 Dhaka time. "Today" is always the Dhaka
  date of `clock.now()` (`getDhakaDateString`), never the UTC date: the bill lists' `overdue` flag, the dashboards and
  the date a cancelled pending lease ends all use it (#56).
- Rent is billed **in advance** for the bill's month. Electricity on month M's bill is the usage
  measured between the reading taken for M−1 and the reading taken for M (i.e. usage of the previous month).

## Bill lines
| Kind | Amount | Prorated? |
|---|---|---|
| `rent` | lease monthly rent | yes |
| `fixed_charge` (one line per charge: service, gas, water, garbage…) | from unit settings | yes |
| `electricity` | `(curr − prev) × rate` (submeter units only) | no |
| `adjustment` | + charge or − discount, with reason | no |
| `late_fee` | see rule 4 | no |

`bill.total = Σ lines`. `bill.paid = Σ allocations` from confirmed, non-void payments.
`bill.balance = total − paid`.

## Statuses
`draft → issued → partially_paid → paid`, plus `void`. **Overdue** is derived, never stored:
`status ∈ {issued, partially_paid} AND today > due_date`.

## Rule 1 — Generation (idempotent)
On the building's `bill_day`, for every live lease (`active` **or** `notice`), create a `draft` bill for that month
unless one already exists. A lease on notice is billed exactly like an active one until it is ended: its last month is
prorated to its `end_date` (Rule 2), and meter readings of its unit price its draft from its own reading chain
(Rule 3), so a notice can never be used to stop billing (#52). Uniqueness is enforced by the DB (`unique (lease_id, period_month)`) so running the
job twice, or on two servers, creates exactly one bill. Submeter units stay `draft` with
`needs_reading = true` until the reading is entered. `due_date = period_month + (due_day − 1)`.

## Rule 2 — Proration
For a month with `D` days:
- Move-in on day `d`: `factor = (D − d + 1) / D`
- Move-out on day `e` (inclusive last day): `factor = e / D`
- `rent_line = roundTaka(rent × factor)`. Same for each fixed charge.

A lease starting after that month's bill day gets its first bill created immediately at lease start.

**Example 2a (move-in).** Rent ৳12,000, service ৳1,000, move-in 18 Nov 2026 (D = 30).
factor = 13/30 → rent = roundTaka(5,200.00) = ৳5,200; service = roundTaka(433.33) = ৳433. Total ৳5,633.

**Example 2b (move-out).** Rent ৳15,000, move-out 10 Feb 2027 (D = 28). factor = 10/28 →
15,000 × 0.357142… = 5,357.14 → ৳5,357.

## Rule 3 — Electricity
`units = curr − prev`, `charge = units × rate_per_unit` (rate in poisha, per building).
- `curr < prev` is rejected unless the reading is flagged `meter_replaced`, in which case
  `units = curr − new_meter_start`.
- The first bill of a lease uses the move-in reading as `prev`.

**Example 3.** prev 1,240, curr 1,395, rate ৳9.00 → 155 × 900 = 139,500 poisha = ৳1,395.

## Rule 4 — Late fee
Checked by the daily job. If `balance > 0` after the end of `due_date + grace_days` and the bill has
no `late_fee` line yet, add one:
- `flat`: the building's flat amount in poisha.
- `percent`: stored in **basis points** (`500 = 5%`, `10000 = 100%`). Pure integer arithmetic: `roundTaka(balance * bp / 10000)` = `Math.round((balancePoisha * lateFeeBasisPoints) / 1_000_000) * 100` whole Taka rounding, zero float math.
Applied **once per bill**, never compounding. A landlord can waive it (the line becomes 0, with a reason, and status is recomputed). If the tenant has already paid part or all of the late fee (`newTotal < paid_poisha`), waiving is rejected with 409 CONFLICT ("Cannot waive late fee that has already been paid").

**Example 4.** Due 10 Dec, grace 2, 5% late fee (500 basis points). Bill ৳14,000, ৳9,000 paid on 5 Dec.
On 13 Dec 00:00 the balance is ৳5,000 → fee ৳250 (25,000 poisha). New balance ৳5,250. On 20 Dec nothing more is added.

## Rule 5 — Payment allocation
A confirmed payment for a lease is allocated **oldest unpaid bill first** (by `period_month`), filling
each bill's balance before moving on. Anything left over becomes **lease credit**. When a bill is issued,
available credit is allocated to it automatically. Available credit is recorded as a negative `credit_entries`
row with `kind: 'applied'` and `bill_id`, directly incrementing `bill.paid_poisha` without generating a
synthetic `payment_allocations` row. The global financial invariant is:
`bill.paid_poisha = Σ payment_allocations.amount_poisha + Σ (-credit_entries.amount_poisha where kind='applied' and bill_id = bill.id) - Σ (credit_entries.amount_poisha where kind='reversed' and bill_id = bill.id) - Σ (credit_entries.amount_poisha where kind='overpayment' and bill_id = bill.id)`.
The last term is money moved off a bill into lease credit; only the move-out adjustment of a paid bill
writes it (Rule 7). Payment overpayments carry `payment_id`, never `bill_id`. Lease credit = Σ `credit_entries`, never negative.
Allocation and the bill status update happen in **one transaction**; if any step fails, nothing is saved.

**Example 5.** Unpaid: Oct balance ৳3,000, Nov balance ৳14,000. Tenant pays ৳20,000 →
Oct ৳3,000 (paid), Nov ৳14,000 (paid), credit ৳3,000. December bill ৳14,000 is issued →
credit ৳3,000 is allocated, balance ৳11,000, status `partially_paid`.

## Rule 6 — Voiding a payment
Delete the payment's allocations, mark the payment `void` (with reason and who did it), recompute the
affected bills' status, and set the receipt to VOID. Credit created by that payment is removed; if the
credit was already used, the later bill becomes unpaid again by that amount. One transaction.
A payment of an `ended` / `ended_with_dues` lease cannot be voided (409): the move-out settlement already
counted it. A correction after move-out is an adjustment.

## Rule 7 — Move-out settlement
`settlement = deposit − (sum of unpaid balances incl. the prorated final bill) + credit`.
Positive → refund to tenant. Negative → tenant still owes; the lease stays `ended_with_dues` until paid.

The **final bill** is the bill of the move-out month, prorated to the days lived (Rule 2):
- no bill yet → created, prorated, issued;
- a `draft` → rewritten prorated (same bill id) and issued; its non-recomputed lines (adjustments) are kept;
- already `issued`, `partially_paid` or `paid` → **adjusted, never re-created**: for rent and each fixed charge on the
  bill an `adjustment` line `Move-out proration: <name>` = prorated − billed (only ever negative; a lease charge is
  matched to the bill's `fixed_charge` line by label, else to an unmatched line of the same amount, else it is skipped
  and the settlement carries a warning, so nothing is ever over- or under-prorated silently), plus on a submeter
  unit an `electricity` line for (move-out reading − the latest reading, i.e. the one of that month if taken).
  The total is recomputed; if the bill had been paid above the new total, `paid_poisha` becomes the new total and the
  excess becomes lease credit (`overpayment` with the bill's id), refunded by the settlement;
- `void` → no final bill.

A bill total is never negative: if a discount pushes the final bill below zero, a balancing `adjustment` line brings it
to 0 and the amount below zero becomes lease credit the same way. The move-out reading is required on submeter units in
every case. The move-out month may not be later than the current Dhaka month nor earlier than the lease's latest bill,
and a `draft` bill of an earlier month blocks the settlement (409: issue or void it first).

**Deposit split.** `applied = max(0, min(deposit held, total dues))`, `refunded = held − applied`
(deposit entries `applied_to_dues` and `refunded`). `creditRefunded = max(0, refund − deposit refunded)`: the part
of the refund that is lease credit.

**The bills are settled at the end**, in the same transaction: the applied deposit is written as lease credit
(`overpayment`, note "deposit applied at move-out"), then the lease's whole credit is applied to its open bills
**oldest period first**, exactly as Rule 5 (`applied` rows, `paid_poisha` + status). Credit left after that is part of
the refund and leaves the ledger (`reversed`, negative, note "credit refunded at move-out"). Afterwards the open
balance of the lease's bills equals `amountOwed`: 0 → `ended`, otherwise `ended_with_dues`. A later payment on the
lease is allocated by Rule 5 (at most the open balance, Rule 8.6); when the open balance reaches 0 the lease becomes
`ended`, whether a payment, an adjustment, a late-fee waiver or a bill void cleared it (same transaction, #54). No late fees and no
reminders are generated for bills of `ended` / `ended_with_dues` leases (the landlord collects by hand).

**Example 7.** Deposit ৳24,000, unpaid Jan ৳2,000, final Feb bill ৳5,357, credit ৳0 →
24,000 − 7,357 = **refund ৳16,643**. Deposit applied ৳7,357 (Jan and Feb are paid from it), refunded ৳16,643.

**Example 7b (the move-out month was already issued).** Rent ৳15,000, service charge ৳1,000; the Feb 2027 bill
(rent ৳15,000 + service ৳1,000 = ৳16,000) is issued and unpaid; move-out 10 Feb 2027 (10/28); deposit ৳24,000.
Prorated rent 5,357, service 357 → lines `Move-out proration: Rent` −9,643 and `Move-out proration: Service` −643;
the Feb total becomes ৳5,714. No other dues → settlement 24,000 − 5,714 = **refund ৳18,286**; deposit applied ৳5,714
pays the Feb bill. If the tenant had already **paid** a ৳15,000 Feb bill (rent only): new total ৳5,357, paid set to
5,357, ৳9,643 becomes credit; dues 0 → refund 24,000 + 9,643 = **৳33,643**, deposit applied 0.

## Rule 8 — Online payment (SSLCommerz)
1. Tenant chooses an amount → API creates a `payment_intent` (status `initiated`, unique `tran_id`) and
   gets a gateway URL from SSLCommerz.
2. Browser goes to SSLCommerz, then returns to our success/fail/cancel page. **The return page never
   changes money**; it only shows "checking…".
3. SSLCommerz calls our **IPN** endpoint. We call the SSLCommerz **validation API** with `val_id`,
   check `status`, `tran_id`, `amount` and `currency` match the intent, then confirm the payment through
   the normal Rule 5 transaction.
4. Idempotent: an IPN for an intent that is already confirmed does nothing. An amount mismatch marks
   the intent `flagged` for the admin's health screen.
6. **Payments after move-out (#53).** A lease cannot be ended (or its settlement previewed) while it has a
   `pending_claim` payment or an `initiated` intent: 409 "Resolve pending payment claims and online payments first"
   (an abandoned checkout expires after 24 h, step 5). On an `ended` lease staff can neither record nor confirm a
   payment (409: the settlement is final; reject the claim and handle the money by hand). On `ended_with_dues` a
   payment is accepted up to the open balance (more → 409) and the lease flips to `ended` when the balance reaches 0.
   An IPN (or the re-check job) whose money cannot be taken this way records **nothing**: the intent becomes
   `flagged` (with its `val_id`), and a `payment.flagged` outbox row tells the landlord "Online payment received after
   move-out — refund it in SSLCommerz". A `flagged` intent is final: a later IPN is not even validated (returns `flagged`) and the re-check job never confirms it, even if the lease could now take the money.
5. A job re-checks intents stuck in `initiated` for more than 30 minutes using the transaction-query API.

## Required unit tests
Every example above (2a, 2b, 3, 4, 5, 7, 7b) as a test (7b: `apps/api/test/move-out/review1.int.test.ts`), plus: leap-year February proration; move-in on
day 1 (factor 1); move-in on the last day; reading lower than previous (rejected); meter replaced;
late fee on a fully paid bill (none); late fee not added twice; waived late fee; payment exactly equal
to dues (no credit); allocation across 3 bills; void a payment whose credit was already used; settlement
with dues larger than the deposit; the percent late fee rounding at ৳x.50.
