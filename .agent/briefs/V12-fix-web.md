# V12 review fixes — web (for: agy gemini-4-hydrogen-high, conversation ed0b96dc)

Read `.agent/briefs/V12-review.md`. Fix findings 1 (web part), 2, 3, 4, 6 (web part), 8 (web part), 10, 11. You cannot run commands; only edit files. Do not commit.

## Contracts (the backend agent is adding these right now; code against them)
- `GET /me` memberships now always include `membershipId` (required, uuid) in the shared schema. In `AuthContext.tsx` remove the optional `authMembershipSchema` extension and the `?? currentOrgMembership?.id` fallback; use `membershipId`. Keep the MaintenancePage unit test mock consistent with the shared type.
- `GET /maintenance?active=true` returns open/assigned/in_progress/resolved only.

## Fixes
- 2: `.age` -> `white-space: nowrap; flex-shrink: 0;` (remove overflow-wrap/max-width); let the location text truncate. Add `data-single-line` to the `<span className="age">` in AgeTag so layout-audit checks it inside data-allow-wrap cards. Add a layout.spec stress case at 768 with a long building name and a resolved card.
- 3: AgeTag shows `resolvedAt` for resolved, `closedAt` for closed (fallback `updatedAt`), short format `Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Dhaka',day:'numeric',month:'short'})`; same short format for `maintenance.autoClosesOn`.
- 4: plural keys: `maintenance.buildingCount_one/_other`, subtitle `{{count}} open across {{buildingsLabel}}`; `ageOld_one/_other`, `ageHoursOld_one/_other`. Ensure en-XA pseudo-locale resolves them (check how en-XA is generated).
- 6: MaintenanceTimeline: when event body is `Closed automatically after 7 days`, show a system label (i18n `maintenance.systemActor` = "BasaManager") instead of the actor name.
- 8: board queries `active: true` for the 4 working columns, plus a separate `status: 'closed'` query (limit 5, newest first if API supports; else as returned) with "Show more" for the Closed column.
- 10: tenant HomePage: `useMaintenanceRequests({ active: true, limit: 3 })`, drop the client-side filter.
- 11: tenant HomePage: join `request:<id>` rooms for own open requests instead of the building room for maintenance updates (keep the building room only if something else needs it, e.g. notices — check).
Scope: apps/web/**, tests/e2e/**. Not apps/api, packages, docs, .agent.
Reply with files changed.
