# ADR-004: Money as integer poisha, billing maths in a pure package

- **Status:** accepted (planning, 2026-11-07; built in task V8)
- **Deciders:** Rony (owner) with the planning agent

## Context

Rent, charges, late fees and deposits are money. Floating-point numbers cannot represent most decimal amounts exactly, and billing rules (proration, rounding, late fees) must be testable without a database.

## Options considered

| Option                                                      | For                                     | Against                                                 |
| ----------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------- |
| Decimal or floating-point columns                           | Familiar                                | Rounding drift; sums that are off by a fraction         |
| Integer **poisha** (1 BDT = 100 poisha) everywhere (chosen) | Exact sums; trivial to compare and test | Must format for display; amounts are bigint in Postgres |
| Billing logic inside services                               | Fewer files                             | Needs a database to test; hard to reason about          |

## Decision

All money is stored and computed as integer poisha. The billing formulas live in `packages/domain` as pure functions with no I/O, tested to a 95% coverage threshold, and the services only load data, call them and save the result. Proration rounds to whole taka (100 poisha). Dates for billing use Asia/Dhaka.

## Consequences

- Every formula has worked examples in `07-BILLING.md` and tests that copy them.
- Display formatting is the web app's job (`apps/web/src/lib/format.ts`).

## Where to see it

[Money & rounding](/concepts/money-and-rounding), [Dates & time zones](/concepts/dates-and-timezones), [Billing](/features/billing), `packages/domain/`.
