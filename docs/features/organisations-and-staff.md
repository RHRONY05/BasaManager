# Organisations & staff

> The tenancy boundary and staff access control. Written in task V6 (stories O1, O4, O5) and corrected in the
> V17 docs pass from the merged code and its tests. If this page and the code disagree, the code wins: fix the page.

## 1. What it does

An **organisation** is the boundary that keeps one landlord's data away from everyone else's. It is created when a
landlord signs up and carries a name, a slug and a status (`active` or `suspended`). Everything else (buildings,
leases, bills, payments) belongs to it through an `org_id` column. The landlord can rename it.

The landlord also manages **staff**: invite a caretaker by email (single-use link, valid 7 days), choose which
buildings the caretaker may see, change those buildings later, revoke an invite that has not been used, and
remove a caretaker. A removed caretaker loses access on the very next request.

Stories from `.agent/01-PRODUCT.md`:

- **O1**: organisation setup (name; the billing rules live on each building, see [buildings & units](./buildings-and-units.md)).
- **O4**: staff management: invite caretakers, list members, list and revoke pending invitations.
- **O5**: caretaker scope: a caretaker only sees the buildings assigned to them; assignments can change at any time.

## 2. Explain it in 2 minutes

> "In BasaManager an organisation is the security boundary. When a landlord signs up, an organisation is created
> and the landlord becomes its `landlord` member. Every property record carries that organisation's id, and the
> database itself refuses to show a row to anyone working inside a different organisation.
>
> The landlord invites caretakers from the Team page. The server makes a random token, stores only its SHA-256
> hash, and emails the link through the outbox. The caretaker opens the link, sets a name and password (or just
> accepts, if they are already signed in with the same email), and becomes a member.
>
> Each caretaker is tied to specific buildings. The API checks that on every request: a building that is not
> assigned answers 404, exactly like a building that does not exist, and a caretaker with no buildings assigned
> sees nothing at all. Changing the assignment takes effect on the next request, and the caretaker's open
> real-time connections leave the rooms of the buildings they lost.
>
> When a caretaker leaves, the landlord removes them. The membership is marked `removed` (never deleted, so old
> maintenance and payment records still know who acted), their building links are dropped, and from then on every
> request they make for that organisation answers 404."

## 3. Level 0 diagram

![Organisations & staff, level 0](../diagrams/organisations-and-staff/l0-org-staff.svg)

Data in: new organisation name, a caretaker's email plus building ids, a new list of building ids. Data out: member
lists with their building ids, pending invitations with expiry, the invitation email through the outbox. Postgres
holds `organizations`, `memberships`, `caretaker_buildings` and `invitations`.

## 4. Level 1 diagram

![Organisations & staff, level 1](../diagrams/organisations-and-staff/l1-org-staff.svg)

Every route in [`orgs.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/orgs/orgs.routes.ts)
runs `generalLimiter`, `requireUser` (signed-in, live session) and `requireMembership` (reads `X-Org-Id`, finds an
`active` membership, answers `404` otherwise and `423 ORG_SUSPENDED` for a suspended organisation). Everything
except `GET /api/org` is `requireRole('landlord')`; creating an invite also needs `requireVerifiedEmail`.
Postgres row-level security is the second lock under every query.

## 5. Level 2 diagram

![Organisations & staff, level 2](../diagrams/organisations-and-staff/l2-caretaker-assignment.svg)

`PUT /api/org/members/:membershipId/buildings` with `{ buildingIds }` runs `OrgsService.updateCaretakerBuildings`:

1. The membership must exist in this organisation and not be `removed` (else 404) and must be a `caretaker` (else 400).
2. Every building id must belong to the organisation and not be archived (else 400, nothing changes).
3. In one `db.$tx`, the member's `caretaker_buildings` rows are deleted and the new ones created.
4. **An empty list means "no buildings"**, not "all buildings": the caretaker then sees an empty building list.
5. After the commit, `updateCaretakerBuildingRooms` moves the user's open sockets: they join the rooms of the new
   buildings and leave the building rooms and `request:<id>` rooms of the buildings they lost.

## 6. Sequence diagrams

### 6.1 Invite a caretaker, accept the invitation

```mermaid
sequenceDiagram
  autonumber
  participant L as Landlord browser
  participant G as Guards (CSRF, requireUser, requireMembership, requireRole, requireVerifiedEmail)
  participant O as OrgsService.inviteCaretaker
  participant DB as Postgres (RLS)
  participant M as Mailer (deliverOutboxNow)
  participant C as Caretaker browser
  participant I as InvitesService

  L->>G: POST /api/org/invites {email, role: caretaker, buildingIds} + X-Org-Id
  G->>O: inviteCaretaker(tenantCtx, data)
  O->>DB: db.$tx: already an active member? buildings valid?
  O->>DB: advisory lock per org, count invites in last 24 h (cap 50, else 429)
  O->>DB: open invite for this email? (409), expire old ones
  O->>DB: INSERT invitations (token_hash = sha256(token), expires_at = +7 days)
  O->>DB: mail budget for this address? then INSERT outbox (type invite.sent)
  O-->>L: 201 {id, email, role, buildingIds, expiresAt}
  O->>M: deliverOutboxNow (the worker retries if it fails)
  M->>C: email with /invite/<token>
  C->>I: GET /api/invites/:token
  I-->>C: orgName, role, inviterName, masked email, userExists
  C->>I: POST /api/invites/:token/accept {fullName, password}
  I->>DB: UPDATE invitations SET accepted_at WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now
  I->>DB: create user (verified) + membership + caretaker_buildings
  I-->>C: 200 + session cookies (bm_at, bm_rt, bm_csrf)
```

### 6.2 Failure path: removing a caretaker, then the caretaker calls the API again

```mermaid
sequenceDiagram
  autonumber
  participant L as Landlord browser
  participant O as OrgsService.removeMember
  participant DB as Postgres (RLS)
  participant RT as Socket.io
  participant C as Removed caretaker

  L->>O: DELETE /api/org/members/:membershipId
  O->>DB: membership found, not removed, role is caretaker (landlord or tenant: 400)
  O->>DB: db.$tx: status = removed, removed_at = now, DELETE caretaker_buildings
  O->>RT: leaveOrgRoom(user, org), emitSessionRevoked(user)
  O-->>L: 200 {success: true}
  C->>DB: next request with X-Org-Id (valid JWT, still a live session)
  Note over C,DB: requireMembership finds status removed
  DB-->>C: 404 NOT_FOUND "Organization not found"
```

## 7. Code walk

1. [`apps/api/src/middleware/org.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/middleware/org.ts):
   - `createRequireMembership` validates `X-Org-Id`, looks up the caller's membership, answers `404` if missing or
     `removed`, `ORG_SUSPENDED` if the organisation is suspended, and sets `req.tenantCtx` and `req.org`.
   - `requireRole(...)` compares the membership's role with the allowed list (`403 FORBIDDEN`).
2. [`orgs.routes.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/orgs/orgs.routes.ts):
   `GET|PATCH /api/org`, `GET /api/org/members`, `PUT /api/org/members/:membershipId/buildings`,
   `DELETE /api/org/members/:membershipId`, `GET|POST /api/org/invites`, `DELETE /api/org/invites/:id`.
3. [`packages/shared/src/api/org.ts`](https://github.com/RHRONY05/BasaManager/blob/main/packages/shared/src/api/org.ts):
   Zod schemas (`updateOrgRequestSchema` is only `name`; `inviteCaretakerRequestSchema` is `email`, `role: 'caretaker'`, `buildingIds`).
4. [`orgs.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/orgs/orgs.service.ts):
   - `getOrg`, `updateOrg`: read and rename (`id`, `name`, `slug`, `status`).
   - `getMembers`: active members with user details and, for caretakers, `buildingIds`.
   - `inviteCaretaker`: the checks in 6.1, the 50-per-day cap (`ORG_INVITES_PER_DAY`), the per-address mail limiter
     (`mailLimiter.allow`; over budget means the invite exists but no mail is sent), then `deliverOutboxNow`.
   - `getInvites`, `revokeInvite`: pending list; revoke sets `revoked_at` (404 other org, 409 already accepted or revoked).
   - `updateCaretakerBuildings`, `removeMember`: described above.
5. [`apps/api/src/modules/invites/invites.service.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/modules/invites/invites.service.ts):
   `preview` (public details, masked email) and `accept` (signed-in user: email must match, else `INVITE_EMAIL_MISMATCH`;
   new user: name and strong password; existing user: password checked with the login lockout helper). The token is
   looked up by hash through the security-definer function `app_find_invitation`.
6. [`apps/api/src/realtime/emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts):
   `updateCaretakerBuildingRooms`, `leaveOrgRoom`, `emitSessionRevoked`.
7. Web: [`TeamPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/TeamPage.tsx)
   (caretakers, open invites, invite dialog, assign-buildings dialog, remove) and
   [`SettingsPage.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/pages/landlord/SettingsPage.tsx)
   (the organisation name form and a link to the account page).

## 8. Where the data lives

| Data                | Store                                                                                                             | Who can read                                 | Who can write                               | Protection                                                                   |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------- |
| Organisation        | Postgres `organizations` (`id`, `name`, `slug`, `status`, `is_demo`, `created_by`)                                | Members of it                                | Landlord renames; admin changes `status`    | RLS on `id`                                                                  |
| Membership          | Postgres `memberships` (`org_id`, `user_id`, `role`, `status`, `removed_at`)                                      | Members of the organisation                  | Landlord (remove), invite accept (create)   | RLS on `org_id`                                                              |
| Caretaker scope     | Postgres `caretaker_buildings` (`org_id`, `membership_id`, `building_id`)                                         | Landlord, the caretaker's own rows           | Landlord                                    | RLS; rows deleted on remove or reassign                                      |
| Invitation          | Postgres `invitations` (`token_hash`, `email`, `role`, `building_ids`, `expires_at`, `accepted_at`, `revoked_at`) | Landlord; the public link works by hash only | Landlord (create, revoke), invitee (accept) | Only the SHA-256 hash is stored; single use; 7 days                          |
| Invite email        | Postgres `outbox` (`type invite.sent`, payload includes the raw token until delivered)                            | Worker only                                  | API insert only                             | `bm_app` cannot read the outbox; finished rows deleted after 30 days         |
| Active organisation | Browser `localStorage` key `bm.activeOrg`                                                                         | The browser                                  | The org switcher                            | Sent as the `X-Org-Id` header; the server re-checks membership every request |

## 9. Data lifecycle

- **Create:** the organisation and the landlord membership are created in the landlord signup transaction
  (`AuthService.signup`); more memberships appear only when an invitation is accepted.
- **Update:** rename through `PATCH /api/org`; reassign buildings through the `PUT`.
- **Remove:** a membership is never hard-deleted. `status = 'removed'` and `removed_at` are set so that
  maintenance events, payments and notices written by that person keep a valid owner. The `caretaker_buildings`
  rows are hard-deleted. A removed member who accepts a new invitation is reactivated on the same row
  (`members-caretakers.int.test.ts`, "a removed member accepting a new invite is reactivated").
- **Invitations:** revoke sets `revoked_at`; accepted and revoked rows stay as history; an expired unrevoked one is
  auto-revoked when the same email is invited again so the unique index allows the new invite.
- **Account deletion:** a landlord cannot delete their account while they own the organisation
  (`LANDLORD_MUST_TRANSFER`); a caretaker's deletion removes their memberships and building links. See
  [data lifecycle & deletion](../concepts/data-lifecycle-and-deletion.md).
- **Suspension:** an admin can suspend the organisation; members then get `423 ORG_SUSPENDED` (see [admin](./admin.md)).

## 10. Edge cases & failure modes

| Case                                                           | What happens                                                              | Where handled                                                                 | Test that proves it                                                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Buildings of another org (or archived) assigned/invited        | `400 VALIDATION_FAILED`, nothing changes                                  | `updateCaretakerBuildings`, `inviteCaretaker`                                 | `members-caretakers.int.test.ts` "rejects buildings of another org and non-caretaker targets, changing nothing" |
| Assigning buildings to a landlord or tenant membership         | `400 VALIDATION_FAILED`                                                   | `updateCaretakerBuildings`                                                    | same test                                                                                                       |
| Empty building list                                            | Valid: the caretaker is unassigned from everything and sees an empty list | `updateCaretakerBuildings`                                                    | `members-caretakers.int.test.ts` "an empty list unassigns everything"                                           |
| Removing the landlord or a tenant                              | `400 VALIDATION_FAILED` (end a tenant's lease instead)                    | `removeMember`                                                                | `members-caretakers.int.test.ts` "cannot remove the landlord or a tenant; another org caretaker is 404"         |
| Removed caretaker keeps using the app                          | `404 NOT_FOUND` on the next request, buildings no longer readable         | `createRequireMembership`                                                     | `members-caretakers.int.test.ts` "a removed caretaker loses access to buildings"                                |
| Caretaker or tenant calls an org-management route              | `403 FORBIDDEN`                                                           | `requireRole('landlord')`                                                     | `members-caretakers.int.test.ts` "caretaker and tenant get 403"                                                 |
| Second open invite for the same email and role                 | `409 CONFLICT`                                                            | `inviteCaretaker`                                                             | `members-caretakers.int.test.ts` "a second open invite for the same email+role is 409 CONFLICT"                 |
| Revoking another organisation's invite                         | `404 NOT_FOUND`                                                           | `revokeInvite` + RLS                                                          | `members-caretakers.int.test.ts` "revoking another org's invite is 404 NOT_FOUND"                               |
| Two people accept the same token at once                       | Exactly one wins; the other gets `TOKEN_INVALID`                          | conditional `UPDATE ... WHERE accepted_at IS NULL` in `InvitesService.accept` | `apps/api/test/auth/invites.int.test.ts` "two concurrent accepts of one token: exactly one wins"                |
| Invite link used after 7 days or after revoke                  | `TOKEN_INVALID`                                                           | `InvitesService.preview` / `accept`                                           | `invites.int.test.ts` "expires 7 days after creation ...", "revoked and unknown tokens are TOKEN_INVALID"       |
| Signed-in user with a different email opens the link           | `INVITE_EMAIL_MISMATCH`, nothing created                                  | `InvitesService.accept`                                                       | `invites.int.test.ts` "a signed-in user with a different email is INVITE_EMAIL_MISMATCH and nothing is created" |
| Unverified landlord invites staff, or the 51st invite in a day | `403 EMAIL_NOT_VERIFIED`; `429 RATE_LIMITED`                              | `requireVerifiedEmail`, `ORG_INVITES_PER_DAY`                                 | `apps/api/test/auth/email-verified.int.test.ts` ("the 51st POST /org/invites in a day is 429 RATE_LIMITED")     |
| Same address already got 3 mails this hour                     | Invite is created, mail silently skipped                                  | `mailLimiter.allow`                                                           | `apps/api/test/auth/security-v16.int.test.ts` ("M1: per-recipient mail limiter", same limiter)                  |
| Mail delivery fails at invite time                             | Invite still created; the worker retries the outbox row                   | `deliverOutboxNow(...).catch`                                                 | `apps/worker/src/jobs/deliverOutbox.test.ts`                                                                    |

## 11. Security

1. **Tenant isolation twice.** Service queries carry `orgId`; RLS blocks cross-organisation access anyway
   ([multi-tenancy & RLS](../concepts/multi-tenancy-and-rls.md)).
2. **No existence leak.** Not a member, removed, or unknown organisation: always `404 Organization not found`.
3. **Tokens hashed.** Only `sha256(token)` is stored; a database dump cannot be used to accept invitations. Invites
   expire after 7 days and work once.
4. **Role rules.** A signed-in staff member cannot be turned into a tenant, and an active tenant cannot be turned
   into a caretaker, by accepting an invite (409).
5. **Abuse limits (V16).** Verified email to invite, 50 staff invites per organisation per day, 3 mails per address
   per hour, login-style lockout when an existing user accepts with a password.
6. **Owner protection.** No endpoint removes or demotes the landlord membership.

## 12. Concepts used

- [Multi-tenancy & Postgres row-level security](../concepts/multi-tenancy-and-rls.md)
- [Authorization (RBAC + resource checks)](../concepts/authorization.md)
- [Notification pipeline & outbox](../concepts/notification-pipeline-outbox.md)
- [Real-time with Socket.io](../concepts/realtime-socketio.md)
- [Authentication & sessions](../concepts/authentication-and-sessions.md) (accept creates a session)

## 13. Tests

- `apps/api/test/org/members-caretakers.int.test.ts`: org read and rename, members, invites, reassignment, removal.
- `apps/api/test/auth/invites.int.test.ts`: preview, accept (new user, signed-in user), single use, race, expiry.
- `apps/api/test/buildings/caretaker-scope.int.test.ts`: what a caretaker can see.
- `apps/api/src/modules/orgs/orgs.service.test.ts`, `apps/api/src/modules/invites/invites.service.flows.test.ts`: unit tests.
- `tests/e2e/buildings-units.spec.ts`: onboarding, building, unit, team invite in a real browser.

```bash
pnpm test:int -- apps/api/test/org apps/api/test/auth/invites.int.test.ts
pnpm test:e2e -- tests/e2e/buildings-units.spec.ts
```

## 14. Try it yourself

1. `pnpm dev`, sign in as the seeded landlord, open **Team** (`/l/team`).
2. **Invite Caretaker**, give an email and pick a building, send. Open Mailpit (`http://localhost:8026`), open the
   mail, follow the link and create the caretaker account.
3. Sign in as the caretaker: only the assigned building appears. As the landlord, open **Edit buildings**, save an
   empty selection, reload as the caretaker: the list is empty.
4. **Break it:** in `apps/api/src/middleware/org.ts` change the "removed" `ApiError.notFound` to a 403 and run
   `pnpm test:int -- apps/api/test/org`. "a removed caretaker loses access to buildings" fails: a 403 would tell the
   removed person that the organisation exists.

## 15. Self-check

1. Why does `requireMembership` answer 404 and not 403 for a stranger?
   <details><summary>Answer</summary>403 says "this exists but you may not". 404 gives the same answer for an organisation that does not exist, so nobody can probe organisation ids.</details>
2. **What happens if** the landlord saves `buildingIds: []` for a caretaker?
   <details><summary>Answer</summary>All their `caretaker_buildings` rows are deleted and the caretaker sees an empty building list. An empty list never means "everything".</details>
3. A caretaker is removed while still signed in. What do they get on the next request, and why does their old session not help?
   <details><summary>Answer</summary>`404 Organization not found`. The access cookie is still valid (they are still a user), but `requireMembership` looks up the membership on every request and sees `removed`. Their sockets are also kicked by `emitSessionRevoked`.</details>
4. **What happens if** two people click the same invite link at the same moment?
   <details><summary>Answer</summary>Both read the invitation, but the accept step is `UPDATE ... WHERE accepted_at IS NULL`; Postgres lets one update succeed and the other matches zero rows, which becomes `TOKEN_INVALID`. Exactly one membership is created.</details>
5. Why is a removed membership kept as a row?
   <details><summary>Answer</summary>Maintenance events, payments and notices point at the person. Deleting the membership would break those links or erase who acted. `status = 'removed'` also lets the same person be reactivated by a new invite.</details>
6. The invite email never arrives. Is the invitation still valid?
   <details><summary>Answer</summary>Yes. The invitation row is written in the same transaction as the outbox row; if the immediate send fails the worker retries, and if the per-address mail budget was exceeded the invite exists but no mail is sent (the landlord can revoke and re-invite later).</details>
7. Why is the raw token not stored?
   <details><summary>Answer</summary>Only `sha256(token)` is stored, so a leaked database cannot be used to accept invitations. The raw token exists only in the email (and briefly in the outbox payload until it is delivered).</details>
