# Brief V15-review1 — fixes for the Opus review of PR #49 (round 1)

Lead decisions (final):

1. **Coverage (blocker 1):** unit tests with a mocked `Tx` for `MoveOutService.buildPlan` (create / rewrite / issued / none branches, discount extras, submeter reading errors) and `UsersService.deleteAccount` (400→401→409 order, doomed-files loop) until `apps/api/src/**` lines ≥ 80 % in `pnpm test:cov`. Never lower thresholds.
2. **Settle the bills at end (blocker 2):** inside the end transaction, after the final bill is written:
   - write a `credit_entries` row `kind:'overpayment'` of `applied` deposit (note "deposit applied at move-out"), then apply the lease's whole available credit to its unpaid bills **oldest period first** (`kind:'applied'`, `bill_id`, bill `paid_poisha` + status recomputed) exactly as Rule 5 allocation does today (reuse the existing allocation helper if there is one);
   - afterwards the unpaid total of the lease's bills = `amountOwedPoisha`; lease status `ended` if 0, else `ended_with_dues`;
   - when a later payment brings an `ended_with_dues` lease's open balance to 0, the payment allocation flips it to `ended`;
   - `applyLateFees` and `issueReminders` skip bills of leases in `ended` / `ended_with_dues` (the landlord collects remaining dues by hand; no automatic charges after move-out);
   - dashboards keep counting remaining dues (they are real money owed).
3. **Issued move-out month (should 3):** when the move-out month's bill is already issued (or paid), add to it: negative `adjustment` lines (prorated − full) for rent and each fixed charge, labelled "Move-out proration", and for submeter units an `electricity` line for (moveOutReading − reading of the previous meter reading), with the move-out reading required (400) for submeter units in every branch. Recompute total and status; if `paid_poisha` > new total, the excess becomes lease credit (`overpayment`) and is part of the settlement (refund). `finalBill` in the settlement object then describes this adjusted bill.
4. **Bound moveOutDate (should 4):** 400 `VALIDATION_FAILED` field `moveOutDate` if its month is after the current Dhaka month, or earlier than the latest bill's `period_month` of the lease.
5. **Post-commit realtime (should 5):** wrap `leaveBuildingRooms` / `leaveOrgRoom` / `emitSessionRevoked` after commit in try/catch + `logger.warn`; response stays 200 and cookies are cleared.
6. **Co-tenant NIDs (should 6):** "sole tenant" = no other lease tenant whose user is not deleted.
7. **Applied never negative (should 7):** `applied = max(0, min(held, totalDues))` in the API and the worker PDF.
8. **Breakdown (should 8):** settlement object gets `depositAppliedPoisha` and `depositRefundedPoisha` (server-computed); `SettlementBreakdown` shows both rows (i18n).
9. Nits: lock the `files` row `FOR UPDATE` in both payment proof attach paths; end catches P2002 on the final-bill create and re-plans in rewrite mode once; `users.service.ts` uses the shared app logger; tenant notice banner date via the existing date formatter; settlement card only for `role === 'landlord'`; `lease.ended` email links to `/account`.
10. Docs: `07-BILLING.md` Rule 7 (+ worked example for the issued-month case), `04-API.md` (end/preview errors, new fields), `docs/features/move-out.md` (data lifecycle, edge cases, code walk) describe the new behaviour.

Must pass: `pnpm typecheck && pnpm lint && pnpm test:cov && pnpm test:int` and the V15 e2e specs (`tests/e2e/move-out.spec.ts`, `account.spec.ts`, desktop + mobile).
