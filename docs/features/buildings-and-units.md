# Buildings & units

> Property hierarchy and the unit charge list. Written in task V6 (stories O2, O3) and rewritten in the V17
> docs pass from the merged code and its tests. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

A landlord describes what they own: **buildings** (name, address, billing days, late-fee rule, electricity rate
and an optional map point) and, inside each building, **units** (a label such as "2A", a floor, a type, a default
rent and an electricity mode). Each unit also keeps a short list of named **fixed charges** (service, lift,
garbage) that the lease form offers as defaults. Whether a unit is occupied is not stored on the unit: it is
worked out from the unit's leases.

Stories from `.agent/01-PRODUCT.md`:

- **O2**: create and manage buildings (address, map point, bill day, due day, grace days, late fee, electricity rate).
- **O3**: manage units in a building (label, floor, type, default rent, meter mode, fixed charges).

## 2. Explain it in 2 minutes

> "Everything starts with a Building. Besides the name and address it holds the rules that every bill in it
> follows: the day the bill is made, the due day, grace days, the late fee and the electricity rate per unit of
> power. That is why the billing settings live on the building and not on each tenant.
>
> Inside a building are Units. A unit has a label, a floor, a type (family flat, bachelor flat, room or shop), a
> default rent in poisha and an electricity mode: none, prepaid or submeter. It also has a small list of named
> fixed charges. Those are only templates: the lease form pre-fills them, and the lease then stores its own copy,
> which is what billing uses.
>
> Nothing is hard-deleted. A landlord archives a building or a unit, and the app refuses while a unit still has a
> pending, active or notice lease. Occupancy is not a column: a unit is occupied when it has an active or notice
> lease. Caretakers see only the buildings they are assigned to, and they cannot change anything. A building that
> is not yours looks exactly like a building that does not exist."

## 3. Level 0 diagram

![Buildings & units, level 0](../diagrams/buildings-and-units/l0-buildings-units.svg)

Data in: building details and billing rules, unit details, a list of named charges. Data out: building cards with
unit counts, unit lists with the current lease, default charges for new leases. Postgres holds `buildings`,
`units` and `unit_charges`, isolated per organisation by row-level security.

## 4. Level 1 diagram

![Buildings & units, level 1](../diagrams/buildings-and-units/l1-buildings-units.svg)

Every route in [`buildings.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/buildings/buildings.routes.ts)
runs the same guards first: `generalLimiter`, `requireUser`, `requireMembership` (reads `X-Org-Id`, answers 404 if
you are not an active member), then `requireRole` on every write. Creating a building also runs
`requireVerifiedEmail` (V16), so an unverified account cannot create data. The caretaker scope is not middleware:
`BuildingsService` looks in `caretaker_buildings` and answers `404 NOT_FOUND` for a building that is not assigned.

## 5. Level 2 diagram

![Buildings & units, level 2: replacing a unit's charge list](../diagrams/buildings-and-units/l2-unit-charges.svg)

Charges are edited through `PATCH /api/units/:id` with a `charges` array. Zod checks each charge (name 1 to 100
characters, `amountPoisha` an integer of at least 0, no two names equal ignoring case).
`BuildingsService.updateUnit` then, inside one `db.$tx`, deletes every `unit_charges` row of the unit and creates
the new ones, then updates the unit fields. Sending `charges` replaces the list; leaving it out keeps the list as it
is. The rows are only defaults: the lease form (`CreateLeaseDialog.tsx`) pre-fills its charges from the unit,
`leases.service.ts` saves what the form submits as `lease_charges`, and billing reads the lease's rows.

## 6. Sequence diagrams

### 6.1 Create a building, add a unit with charges

```mermaid
sequenceDiagram
  autonumber
  participant L as Landlord browser
  participant G as Guards (requireUser, requireMembership, requireRole, requireVerifiedEmail)
  participant S as BuildingsService
  participant DB as Postgres (RLS)

  L->>G: POST /api/buildings {name, address, area, city, billDay, dueDay, ...}
  G->>S: createBuilding(tenantCtx, data)
  S->>DB: db.$tx: INSERT buildings (org_id from the session)
  S-->>L: 201 {data: building}

  L->>G: POST /api/buildings/:id/units {label, floor, type, defaultRentPoisha, electricityMode, charges}
  G->>S: createUnit(tenantCtx, buildingId, data)
  S->>DB: building exists, not archived, in this org?
  S->>DB: same label already in this building?
  S->>DB: INSERT units, then INSERT one unit_charges row per charge
  S-->>L: 201 {data: unit with charges}
```

### 6.2 Failure path: a caretaker asks for a building that is not theirs

```mermaid
sequenceDiagram
  autonumber
  participant C as Caretaker browser
  participant G as Guards
  participant S as BuildingsService
  participant DB as Postgres (RLS)

  C->>G: GET /api/buildings/:id
  G->>S: getBuilding(tenantCtx, id, membershipId)
  Note over S: role is caretaker
  S->>DB: caretaker_buildings where membership + building
  DB-->>S: no row
  S-->>C: 404 NOT_FOUND "Building not found"
  Note over C,S: Same answer as for an id that does not exist
```

## 7. Code walk

Request in, to response out:

1. [`apps/api/src/app.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/app.ts) mounts
   `createBuildingsRoutes` at `/api/buildings` and `createUnitsRoutes` at `/api/units`.
2. [`buildings.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/buildings/buildings.routes.ts)
   lists the routes and their guards: `GET /api/buildings`, `POST /api/buildings`, `GET|PATCH /api/buildings/:id`,
   `POST /api/buildings/:id/archive`, `GET|POST /api/buildings/:id/units`, `PATCH /api/units/:id`,
   `POST /api/units/:id/archive`. Writes need `requireRole('landlord')`; listing units needs landlord or caretaker.
3. [`packages/shared/src/api/buildings.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/buildings.ts)
   holds the Zod schemas that `validate()` applies: day ranges (bill day 1 to 28, due day on or after bill day,
   grace days 0 to 15), percent late fee at most 10000 basis points, latitude and longitude ranges.
4. [`buildings.controller.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/buildings/buildings.controller.ts)
   reads the validated input and the tenant context and answers in the `{ data }` envelope.
5. [`buildings.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/buildings/buildings.service.ts):
   - `listBuildings` and `getBuilding` build the role filter (caretaker: assigned buildings; tenant: the building of
     their own lease) and compute `unitCount`, `occupiedCount` and `noticeCount` from the units' leases.
   - `createBuilding` and `updateBuilding` write the building; the update merges old and new values to re-check
     "due day not before bill day" and the percent cap.
   - `archiveBuilding` sets `archived_at` unless any unit has a pending, active or notice lease (`409 CONFLICT`).
   - `listUnits` returns units ordered by floor then label, with charges and the newest open lease.
   - `createUnit` checks the building, rejects a duplicate label (`409`), inserts the unit and its charges.
   - `updateUnit` renames (duplicate check), replaces charges, updates fields, returns the unit with its lease.
   - `archiveUnit` mirrors `archiveBuilding` for one unit.
6. Web: [`BuildingsPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/BuildingsPage.tsx)
   (cards) with `AddBuildingDialog.tsx`; [`BuildingDetailPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/BuildingDetailPage.tsx)
   with tabs Units, Billing, Notices and Map; [`UnitDrawer.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/UnitDrawer.tsx)
   edits a unit and its charges or archives it; `AddUnitDialog.tsx` creates one;
   [`BuildingMap.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/components/domain/BuildingMap.tsx)
   shows the Leaflet map on OpenStreetMap tiles.

## 8. Where the data lives

| Data            | Store                                                                                                 | Who can read                                                       | Who can write                        | Protection                                            |
| --------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------ | ----------------------------------------------------- |
| Building        | Postgres `buildings` (name, address, area, city, `lat`, `lng`, billing rules, `archived_at`)          | Landlord all; caretaker assigned; tenant the building of own lease | Landlord (verified email to create)  | RLS on `org_id`; check constraints on days, late fee  |
| Unit            | Postgres `units` (`label`, `floor`, `type`, `default_rent_poisha`, `electricity_mode`, `archived_at`) | Landlord; caretaker of an assigned building                        | Landlord                             | RLS; unique `(org_id, building_id, label)`; rent >= 0 |
| Unit charge     | Postgres `unit_charges` (`name`, `amount_poisha`)                                                     | Landlord; caretaker of an assigned building (through the unit)     | Landlord, replaced as a set          | RLS; unique `(org_id, unit_id, name)`; amount >= 0    |
| Caretaker scope | Postgres `caretaker_buildings` (membership, building)                                                 | Landlord, the caretaker's own rows                                 | Landlord (see organisations & staff) | RLS; cascades when the membership or building goes    |
| Map tiles       | OpenStreetMap servers (the browser fetches them)                                                      | Public                                                             | Not ours                             | Our database only holds the point (`lat`, `lng`)      |

## 9. Data lifecycle

- **Create:** `POST /api/buildings`, `POST /api/buildings/:id/units`. Rent and charges are stored as integer
  poisha (`BigInt` in Prisma).
- **Update:** `PATCH /api/buildings/:id` and `PATCH /api/units/:id`. Changing a building's billing rules affects
  bills generated afterwards, never bills that already exist.
- **Delete = archive.** `archived_at` is set and the row stays, so old leases, bills and receipts keep pointing at
  it. Archived buildings and units drop out of lists. The archive is refused with `409 CONFLICT` while a pending,
  active or notice lease exists; an ended lease does not block it
  (`buildings-units.int.test.ts`, "an ended lease does not block archiving").
- **Unit charges:** replaced as a set on each update. They would be removed by foreign-key cascade only if a unit
  row itself were deleted, which the API never does.
- **Caretaker assignments** survive an archive (the building drops out of the caretaker's list but the assignment
  row is kept); reassigning to an archived building is rejected.
- **Account deletion and retention:** see [data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md).
  Buildings and units belong to the organisation, not to a person, so deleting a user's account does not touch them.

## 10. Edge cases & failure modes

| Case                                                          | What happens                                           | Where handled                                                                     | Test that proves it                                                                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Two requests create the same unit label at once               | Exactly one `201`, the other `409 CONFLICT`; one row   | duplicate check plus unique `(org_id, building_id, label)`; `P2002` mapped to 409 | `buildings-units.int.test.ts` "two concurrent creates of the same label: exactly one wins"                                     |
| Archive a building or unit with a pending/active/notice lease | `409 CONFLICT`, nothing changes                        | `archiveBuilding`, `archiveUnit`                                                  | `buildings-units.int.test.ts` "409 CONFLICT while a %s lease exists"                                                           |
| Caretaker opens a building they are not assigned to           | `404 NOT_FOUND`, same as a missing id                  | `getBuilding`, `listUnits`                                                        | `caretaker-scope.int.test.ts` "GET /buildings/:id of an unassigned building is 404 NOT_FOUND, identical to a non-existent one" |
| Caretaker tries to write, even on an assigned building        | `403 FORBIDDEN` (role beats scope)                     | `requireRole('landlord')`                                                         | `caretaker-scope.int.test.ts` "write routes are 403 for a caretaker even on an assigned building"                              |
| Another organisation's landlord uses your building id         | `404`, nothing changes                                 | RLS plus `orgId` in every query                                                   | `buildings-units.int.test.ts` "another org's landlord gets 404 and nothing changes"                                            |
| Duplicate or negative charge, bad type, negative rent         | `400 VALIDATION_FAILED` or `409`, nothing saved        | Zod schemas, `createUnit`                                                         | `buildings-units.int.test.ts` "duplicate charge names or negative amounts are VALIDATION_FAILED / CONFLICT, nothing saved"     |
| Due day before bill day, percent late fee over 100%           | Rejected; on update the check uses old plus new values | shared schema `superRefine`, `updateBuilding`                                     | `buildings-units.int.test.ts` "rejects out-of-range values and changes nothing"                                                |
| Add a unit to an archived building                            | `404 NOT_FOUND`                                        | `createUnit`                                                                      | `buildings-units.int.test.ts` "returns 404 when trying to add unit to archived building"                                       |
| Unverified account creates a building                         | `403 EMAIL_NOT_VERIFIED`                               | `requireVerifiedEmail`                                                            | `apps/api/test/auth/email-verified.int.test.ts`                                                                                |
| Tenant lists a building's units                               | `403`                                                  | `requireRole('landlord', 'caretaker')`                                            | `buildings-units.int.test.ts` "tenant gets 403"                                                                                |

## 11. Security

1. **Tenant isolation twice.** Every query carries `orgId`, and Postgres RLS on `buildings`, `units` and
   `unit_charges` blocks anything else even if a query forgot it ([multi-tenancy & RLS](../concepts/multi-tenancy-and-rls.md)).
2. **No existence leak.** Another organisation's building and an unassigned building both answer 404.
3. **Role beats scope.** Caretakers have read access to assigned buildings only; every write is landlord-only.
4. **Integer money.** Rent, charges and the electricity rate are integer poisha, checked `>= 0` in Zod and again by
   database check constraints (`units_default_rent_check`, `unit_charges_amount_check`).
5. **Verified email** before the first building is created (V16 finding M1).

## 12. Concepts used

- [Multi-tenancy & Postgres row-level security](../concepts/multi-tenancy-and-rls.md)
- [Authorization (RBAC + resource checks)](../concepts/authorization.md)
- [Money as integers & rounding](../concepts/money-and-rounding.md)
- [Validation at boundaries (Zod)](../concepts/validation-with-zod.md)
- [Idempotency & unique constraints](../concepts/idempotency.md) (the duplicate-label race)

## 13. Tests

- `apps/api/test/buildings/buildings-units.int.test.ts` (33 tests): building and unit CRUD, archive guards,
  validation, the concurrent-label race, cross-org 404s.
- `apps/api/test/buildings/caretaker-scope.int.test.ts` (13 tests): assigned-only lists, 404 for unassigned,
  role beats scope, reassignment without re-login.
- `apps/api/src/modules/buildings/buildings.service.test.ts` and `buildings.controller.test.ts`: unit tests.
- `tests/e2e/buildings-units.spec.ts`: landlord onboarding, add building, add unit, team invite, desktop and mobile.

```bash
pnpm test
pnpm test:int -- apps/api/test/buildings
pnpm test:e2e -- tests/e2e/buildings-units.spec.ts
```

## 14. Try it yourself

1. `pnpm dev`, sign in as the seeded landlord (see the README), open `/l/buildings`.
2. **Add Building**, fill the form, save. Open it and add a unit with a charge such as "Service" for ৳1,500.
3. Open the unit drawer and change the charges. In the browser network tab you will see one `PATCH /api/units/:id`
   carrying the whole `charges` array.
4. **Break it:** in `buildings.service.ts`, remove the lease check in `archiveUnit`, then run
   `pnpm test:int -- apps/api/test/buildings`. The "409 CONFLICT while a ... lease exists" tests fail, which shows
   that this one check is what stops a landlord from archiving a unit that has a tenant.

## 15. Self-check

1. Where is a unit's "occupied" state stored?
   <details><summary>Answer</summary>Nowhere. `toBuildingDto` counts units that have a lease with status `active` or `notice`; `listUnits` attaches the newest pending, active or notice lease to each unit.</details>
2. A caretaker calls `GET /api/buildings/<id of a building they are not assigned to>`. What do they get and why?
   <details><summary>Answer</summary>`404 NOT_FOUND "Building not found"`, the same as for a random id, so they cannot learn which buildings exist. `getBuilding` looks in `caretaker_buildings` first.</details>
3. **What happens if** two browser tabs create unit "2A" in the same building at the same moment?
   <details><summary>Answer</summary>One gets 201 and the other 409. Both may pass the "label exists?" check, but the unique constraint on `(org_id, building_id, label)` rejects the second insert and the service turns the `P2002` error into 409.</details>
4. **What happens if** the landlord archives a building while one of its units has a lease on notice?
   <details><summary>Answer</summary>`archiveBuilding` finds a lease with status `notice` (pending, active and notice all block) and answers `409 CONFLICT`; `archived_at` stays null.</details>
5. How are a unit's fixed charges edited, and do they change existing leases?
   <details><summary>Answer</summary>`PATCH /api/units/:id` with a `charges` array deletes the unit's rows and creates the new ones in one transaction. Existing leases are not touched, because a lease keeps its own copy in `lease_charges`.</details>
6. Why does a building hold the bill day, due day and late-fee rule instead of each lease?
   <details><summary>Answer</summary>All tenants of one building share the same rules, so the billing job reads them from the building. A change only affects bills made after it.</details>
7. Why is "delete a building" really an archive?
   <details><summary>Answer</summary>Leases, bills, receipts and maintenance requests point at the building and unit. Keeping the row (with `archived_at`) keeps that history intact and lets lists simply filter it out.</details>
