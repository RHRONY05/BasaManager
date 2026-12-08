# ADR-002: One shared schema, org_id on every row, enforced twice (service + Postgres RLS)

- **Status:** accepted (planning, 2026-11-07; built in task V4)
- **Deciders:** Rony (owner) with the planning agent

## Context

BasaManager serves many landlords from one deployment. A landlord must never see another landlord's buildings, tenants or money, and a bug in one query must not be able to leak data.

## Options considered

| Option                                                                                                    | For                                                                         | Against                                                                                                           |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Database (or schema) per organisation                                                                     | Strongest wall; easy to delete one customer                                 | Migrations run N times, connection pools multiply, cross-org admin reports are hard, far too heavy for a small VM |
| One schema, `org_id` filter in code only (the usual way)                                                  | Simple                                                                      | One forgotten `WHERE org_id = ...` is a data leak, and nothing catches it                                         |
| One schema, `org_id` on every row, **checked in the service and by Postgres row-level security** (chosen) | Two independent locks; a missed filter returns zero rows instead of leaking | Every query runs inside a transaction that sets the context; more setup and more tests                            |

## Decision

Every organisation-owned table has an `org_id`. The API connects as the non-owner role `bm_app` (no `BYPASSRLS`) and every request runs through `db.$tx`, which sets `app.org_id` and `app.user_id` for that transaction only. RLS policies in SQL migrations compare each row to those settings. The service layer also filters by org and by role scope (a caretaker's buildings, a tenant's lease).

## Consequences

- Tests must prove isolation, not assume it (`apps/api/test/tenant-isolation.int.test.ts`, `tests/e2e/isolation.spec.ts`).
- A background job has no request, so the worker uses its own role (`bm_worker`, `BYPASSRLS`).
- Fixtures are inserted as the owner and assertions run as `bm_app`, otherwise an isolation test could pass for the wrong reason.

## Where to see it

[Multi-tenancy & row-level security](/concepts/multi-tenancy-and-rls), [Authorization](/concepts/authorization), `apps/api/src/config/db.ts`, `apps/api/prisma/migrations/`.
