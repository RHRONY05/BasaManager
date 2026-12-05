# Goal 4 bug hunt fixes (issues #36–#45) — branch fix/goal4-bughunt

Issue texts: `gh issue view <n>`. Every fix gets a regression test that fails without it. Lead decisions below are final.

## Lead decisions
- **#36 rooms.** Server-side staff rooms, joined automatically on connect (extend `joinStaffOrgRooms` in apps/api/src/realtime/io.ts, re-checked like org rooms): landlord sockets join `org:<orgId>:landlord`; caretaker sockets join `building:<buildingId>:staff` for each assigned building. Emits:
  - `maintenance:updated` → `request:<id>`, `org:<orgId>:landlord`, `building:<buildingId>:staff` (never plain `building:<id>`).
  - bill/payment events currently sent to `org:<id>` → `org:<orgId>:landlord` + `building:<buildingId>:staff` of the lease's building (+ the tenant's `user:` room as today).
  - `notice:posted` stays on `building:<id>` (tenants + staff need it).
  - Keep plain `org:<id>` only for events every staff member may see; list any remaining in your reply.
  Clients need no change (staff rooms are server-joined). Integration/unit tests: a tenant in `building:<id>` does not receive another tenant's `maintenance:updated`; a caretaker of building A does not receive bill/payment events of building B.
- **#37.** Add a per-user upload limiter on `POST /files` (e.g. 30 uploads / 10 min per user, 429 `RATE_LIMITED` per 04 conventions, Redis-backed like the existing limiter). Orphan (never attached) file cleanup is **scheduled to V15** (retention), not done here.
- **#38 ordering.** Server: `status=closed` → `closedAt desc, id desc`; tenant callers → `createdAt desc`; staff otherwise → `priority desc, createdAt asc` (working queue). Cursor must stay stable. Web: tenant "Active" chip uses the `active=true` server filter; caretaker Today uses `active: true` + Load more.
- **#39.** Board: show the closed-query error/retry when no active requests (desktop) and on the mobile Closed chip; caretaker Today claims badge hidden (not "0") when its query fails.
- **#40.** Server: when a lease ends or a caretaker is unassigned / membership removed, make that user's sockets leave the affected `building:*` / `request:*` / staff rooms (`io.in('user:<id>').socketsLeave(...)`), and `canJoinRoom` already refuses rejoin. Web: handle `room:join` acks (`ok:false` → stop retrying that room, log once).
- **#41.** autoCloseRequests emits `maintenance:updated` (via the worker's guarded Redis publish, same rooms as #36) for each closed request.
- **#42.** Socket.io handshake: reject when `Origin` is present and not equal to `APP_URL`'s origin (allow missing Origin for non-browser clients only in test/dev if needed; document).
- **#43.** Use the injectable clock (`ctx.now?.() ?? new Date()` pattern used by other jobs).
- **#44.** Register all `/api/files` routes in scripts/openapi.mjs; run `pnpm openapi`.
- **#45.** Implement states.spec checks 5 (mutation pending: button disabled + progress) and 6 (filters keep old results dimmed with aria-busy) against a real page each, per .claude/skills/ui-states.

## Split (two agents, disjoint files, same worktree; do not commit — the lead commits)
- **Backend agent:** #36, #37, #38 (server), #40 (server), #41, #42, #43, #44. Files: apps/api/**, apps/worker/**, packages/shared/** (if needed), scripts/openapi.mjs, docs/reference/openapi.json, docs/features/** + docs/concepts/realtime* (update rooms/ordering text).
- **Web agent:** #38 (web), #39, #40 (web), #45. Files: apps/web/**, tests/e2e/**.
