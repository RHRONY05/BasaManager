# ADR-006: Online payments through SSLCommerz, money changes only on the validated IPN

- **Status:** accepted (planning, 2026-11-07; built in task V10)
- **Deciders:** Rony (owner) with the planning agent

## Context

Tenants pay rent online or hand over cash or bKash. A tenant's browser can be closed, replayed or forged, so it cannot be what marks a bill paid.

## Options considered

| Option                                                                                                                                       | For                                                                                                        | Against                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Trust the redirect back to our site                                                                                                          | Simple                                                                                                     | Anyone can open the success URL                                 |
| Only manual payments                                                                                                                         | No gateway risk                                                                                            | Not what Bangladeshi tenants expect                             |
| **SSLCommerz sandbox**: init, redirect, server-to-server IPN, then the validation API (chosen), plus manual payments with staff confirmation | Money changes only after the gateway confirms to our server and the validation API returns the real amount | Sandbox only in this project; needs a public IPN URL on staging |

## Decision

The return redirect never changes money. The IPN is verified against the validation API (the amount must equal the stored intent, otherwise the intent is flagged), then payment, allocation and receipt are written in one transaction with the lease row locked. A worker job re-checks intents whose IPN never arrived. Manual payments are recorded by staff or claimed by the tenant and confirmed by staff.

## Consequences

- A replayed IPN changes nothing (idempotent).
- Production would need a live merchant account; that is out of scope.

## Where to see it

[Payments](/features/payments), [Payment gateways & webhooks](/concepts/payment-gateways-and-webhooks), `apps/api/src/modules/payments/`.
