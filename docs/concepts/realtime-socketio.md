# Real-time with Socket.io

> How BasaManager authenticates WebSocket connections from `httpOnly` cookies, scopes broadcasts with rooms, and bridges the worker process to browser tabs via Redis.

## What problem it solves

Without a live push channel, a tenant waiting for a new bill or a payment confirmation has to hit Refresh or wait for slow HTTP polling. Polling every few seconds wastes mobile battery and pounds the API with empty `304`/`200` checks.

On the flip side, opening raw WebSockets creates three classic bugs:

1. **Unauthenticated sockets**: Browser `WebSocket` connections cannot easily attach custom `Authorization: Bearer` headers, so teams sometimes leak events or fall back to putting JWTs in query strings (which leak into server logs and browser history).
2. **Broken multi-process broadcasts**: Our background worker (`apps/worker`) is a separate Node process from the API server (`apps/api`). When `deliverOutbox` finishes delivering a notification, it does not hold the user's open TCP socket.
3. **Bundle bloat on public pages**: Loading `socket.io-client` upfront forces visitors on `/` and `/login` to download WebSocket code they cannot even use yet.

BasaManager solves all three with cookie-authenticated Socket.io, server-verified room joins, `@socket.io/redis-adapter` + `@socket.io/redis-emitter`, and a dynamic `import('socket.io-client')` wrapper.

## How it works here

1. **Cookie-Based Handshake Auth (`io.use`)**:
   In [`apps/api/src/realtime/io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts), `attachRealtime` attaches Socket.io to the Express HTTP server (`cors: { origin: env.APP_URL, credentials: true }`). Before any socket connects:
   - `allowRequest` refuses the handshake when an `Origin` header is present and is not `APP_URL`'s origin (`isAllowedSocketOrigin`). Browsers always send `Origin`, so a page on another same-site subdomain cannot reuse the `SameSite=Lax` access cookie to open a socket. A request without `Origin` is a non-browser client: it is refused when `APP_ENV` is `staging` or `prod` (nothing legitimate connects that way there) and allowed on `dev`/`test`, where it still needs a valid cookie.
   - Middleware parses the `bm_at` JWT cookie from `socket.handshake.headers.cookie` (`COOKIE_ACCESS_NAME`).
   - Verifies the JWT signature and expiry with `verifyAccessToken`.
   - Unconditionally checks the `sessions` table in Postgres (`prisma.session.findUnique`) to confirm the session (`payload.sid`) still exists and `revokedAt === null`.
   - Rejects unauthenticated or revoked handshakes with `connect_error`.
2. **Rooms & Authorization**:
   - On connection, every socket automatically joins `user:${userId}` and `family:${familyId}`. Staff sockets also join server-only rooms (`joinStaffRooms`, re-checked once after joining): `org:<orgId>` for every active landlord or caretaker membership (only events safe for every caretaker of the org may ever use it), `org:<orgId>:landlord` for landlords, and `building:<id>:staff` for each building a caretaker is assigned to. Clients can never `room:join` these.
   - Which room an event goes to decides who sees it. `maintenance:updated` goes to `request:<id>`, `org:<orgId>:landlord` and `building:<buildingId>:staff`; `bill:updated` / `payment:updated` go to the tenant's `user:<id>`, `org:<orgId>:landlord` and the lease building's `building:<id>:staff`. Only `notice:posted` uses the shared `building:<id>` room, because every tenant of the building may see a notice; since V15 it is also sent to `building:<id>:staff` so assigned caretakers (who never join the tenant room) hear it too. No event is sent to plain `org:<id>` today: a caretaker of building A sits in it and must not hear building B's bills. **When a lease ends (V15)**, `MoveOutService.endLease` calls `leaveBuildingRooms` for each former tenant (building room, staff room and the lease's request rooms) and `leaveOrgRoom` for each removed membership, only after the transaction commits; a tenant with another live lease in the same building keeps that building (test `apps/api/test/move-out/realtime.int.test.ts`).
   - Clients can request `room:join` / `room:leave` with `{ type: 'building' | 'request', id: uuid }`. The server validates `canJoinRoom(prisma, userId, type, id)` inside `db.$tx`:
     - For `building:<id>`: landlord owns the org's building, caretaker is in `caretaker_buildings`, or tenant has an `active` or `notice` lease in that building.
     - For `request:<id>`: landlord belongs to the request's org, caretaker is assigned to `request.buildingId` in `caretaker_buildings`, or tenant has a `lease_tenants` link to `request.leaseId`.
   - When a landlord updates caretaker building assignments, [`apps/api/src/realtime/emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts) (`updateCaretakerBuildingRooms`) immediately moves that caretaker's open sockets between `building:<id>` / `building:<id>:staff` rooms and makes them leave the `request:<id>` rooms of every building they lost (`leaveBuildingRooms`; `canJoinRoom` refuses a rejoin). When a member is removed, `leaveOrgRoom` removes them from `org:<id>` and `emitSessionRevoked` disconnects sockets; refresh-token reuse detection scopes revocation via `{ onlyFamilyId: session.familyId }`. For maintenance changes, `emitMaintenanceUpdated` broadcasts `maintenance:updated` (`{ requestId, status, eventId }`) directly from the API server after transaction commit to `request:<id>`, `org:<orgId>:landlord` and `building:<buildingId>:staff` (which fans out across API instances via the Redis adapter). The worker's `autoCloseRequests` job sends the same event to the same rooms after it closes a request.
3. **Redis Adapter (API) + Redis Emitter (Worker)**:
   - `attachRealtime` creates two duplicated Redis clients (`pubClient`, `subClient`) and mounts `@socket.io/redis-adapter`.
   - The worker uses `@socket.io/redis-emitter` through `createGuardedEmitter` ([`apps/worker/src/lib/socketEmitter.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/lib/socketEmitter.ts); a failed Redis publish is logged, never thrown) to publish `notification:new` (to `user:<id>`), `bill:updated` / `payment:updated` (from `deliverOutbox`) and `maintenance:updated` (from `autoCloseRequests`) through Redis without running its own HTTP/WebSocket server.
4. **Lazy Client & Cache Invalidation**:
   - [`apps/web/src/lib/socket.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/socket.ts) dynamically imports `socket.io-client` (`await import('socket.io-client')`) with `withCredentials: true` only inside [`apps/web/src/app/RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx) when `status === 'signedIn'`.
   - `RealtimeProvider` provides `useRealtimeRoom`, `useRealtimeRooms` (reference-counted `room:join` / `room:leave` with automatic re-join on reconnect), and `useLastMaintenanceUpdate()` (2.5-second highlight window).
   - Events trigger targeted TanStack Query invalidations (`keys.notifications()`, `keys.unreadNotificationCount()`, `['bills']`, `['payments']`, `keys.dues()`, `['maintenance']`, `keys.maintenanceRequest(requestId)`) instead of duplicating server state in a second client store.

## Diagram

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (RealtimeProvider)
  participant API as API Server (attachRealtime)
  participant DB as PostgreSQL (sessions & memberships)
  participant R as Redis (Adapter Pub/Sub)
  participant W as Worker (Redis Emitter)

  B->>API: Socket.io handshake (Cookie: bm_at=..., Origin)
  API->>API: allowRequest: Origin equal to APP_URL origin (missing only on dev/test)
  API->>API: verifyAccessToken(bm_at)
  API->>DB: session.findUnique({ id: payload.sid })
  alt Missing token, bad JWT, or session revoked
    API-->>B: connect_error (rejected)
  else Valid active session
    API->>API: socket.join("user:" + userId), socket.join("family:" + familyId), staff rooms (org, org:landlord, building:staff)
    API-->>B: connect
  end

  Note over W,R: Later, worker delivers an outbox notification
  W->>R: Emitter.to("user:" + userId).emit("notification:new", { id, type, title, link })
  R-->>API: Pub/Sub frame delivered to API Socket.io adapter
  API-->>B: notification:new
  B->>B: queryClient.invalidateQueries(notifications & unread-count)
```

## Gotchas

1. **Cookie `SameSite` and origin alignment**:
   Socket.io sends `bm_at` automatically because `withCredentials: true` is enabled and Vite proxies `/socket.io` (with `ws: true` in [`apps/web/vite.config.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/vite.config.ts)) on the same origin, matching `cors.origin = env.APP_URL`. `cors` only adds headers to long-polling responses; it does not stop a WebSocket upgrade, which is why `allowRequest` checks `Origin` itself. Behind Caddy the browser's `Origin` is passed through unchanged, so it must equal `APP_URL` exactly (scheme, host and port).
2. **Short-lived `bm_at` during long-lived tabs**:
   Access tokens expire after 15 minutes (`JWT_ACCESS_TTL_SECONDS`). Because Socket.io does not automatically retry handshake middleware rejections, [`RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx) catches auth `connect_error` events, invokes the single-flight `runSingleFlightRefresh('/socket.io')` from [`client.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/api/client.ts), and calls `socket.connect()` with capped exponential backoff (stopping cleanly if refresh fails/session is signed out).
3. **Socket events are best-effort signals, not source of truth**:
   Socket.io payloads only carry IDs and summaries (never sensitive amounts or secrets), and trigger a TanStack Query refetch. If a client was offline when `notification:new` fired, the notification is still safely stored in Postgres (`notifications`) and loads on next focus or page load.
4. **Session revocation must check Postgres, not just JWT expiry**:
   Because JWTs are stateless until they expire, `io.use` explicitly queries `prisma.session.findUnique` so a revoked session cannot open a new socket before its 15-minute JWT expires, while `emitSessionRevoked` kicks already-connected sockets immediately.
5. **Room membership is fixed at join time**:
   `canJoinRoom` runs once, when the socket joins. When access is lost later (caretaker unassigned, membership removed, lease ended), the server must actively remove the user's sockets (`updateCaretakerBuildingRooms` / `leaveBuildingRooms` / `leaveOrgRoom` + `emitSessionRevoked`); otherwise the open tab keeps hearing that building until it reconnects.

## Where in code

- [`apps/api/src/realtime/io.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/io.ts): `attachRealtime`, `bm_at` cookie handshake auth, `allowRequest` Origin check, `user:<id>` / `family:<id>` / staff rooms auto-join (`joinStaffRooms`), `canJoinRoom`, and Redis adapter setup.
- [`apps/api/src/realtime/emit.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/realtime/emit.ts): `rooms` (re-exported from `packages/shared/src/realtime/rooms.ts`, which also holds `maintenanceUpdatedRooms` and `staffRooms`; API and worker share it), `emitSessionRevoked`, `leaveOrgRoom`, `leaveBuildingRooms`, `updateCaretakerBuildingRooms`, `emitNoticePosted` (`building:<id>` and `building:<id>:staff`) and `emitMaintenanceUpdated` (`request:<id>` + `org:<id>:landlord` + `building:<id>:staff`).
- [`apps/api/src/server.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/src/server.ts): Calls `attachRealtime` on boot and `realtime.close()` on graceful shutdown.
- [`apps/worker/src/jobs/deliverOutbox.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/deliverOutbox.ts): `resolveEmitter` emitting `notification:new`, `bill:updated` and `payment:updated` (staff rooms from `staffRooms(orgId, buildingId)` in `@bm/shared`; all rooms of one event go in a single `emitter.to([...])` so a socket in two of them hears it once); [`autoCloseRequests.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/worker/src/jobs/autoCloseRequests.ts) emits `maintenance:updated`.
- [`apps/web/src/lib/socket.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/lib/socket.ts): Lazy dynamic import of `socket.io-client`.
- [`apps/web/src/app/RealtimeProvider.tsx`](https://github.com/RHRONY05/BasaManager/blob/main/apps/web/src/app/RealtimeProvider.tsx): Lifecycle management, TanStack Query invalidation, `session:revoked` sign-out, and reconnect indicator.
- [`apps/api/test/auth/realtime.int.test.ts`](https://github.com/RHRONY05/BasaManager/blob/main/apps/api/test/auth/realtime.int.test.ts) & [`tests/e2e/notifications.spec.ts`](https://github.com/RHRONY05/BasaManager/blob/main/tests/e2e/notifications.spec.ts): Integration and E2E tests proving cookie handshake auth, revocation kick, and live bell updates.

## Self-check

<details>
<summary>1. Why does Socket.io read <code>bm_at</code> from cookies instead of accepting a userId or token in the query string?</summary>
Query strings appear in proxy access logs, error reports, and browser history. Reading the <code>httpOnly</code> <code>bm_at</code> cookie during the HTTP upgrade handshake keeps tokens invisible to JavaScript and logs, and verifying the JWT + Postgres session prevents impersonation.
</details>

<details>
<summary>2. How can the background worker emit <code>notification:new</code> to a browser tab connected to the API server?</summary>
The API server mounts <code>@socket.io/redis-adapter</code>, and the worker uses <code>@socket.io/redis-emitter</code> against the same Redis instance. When the worker calls <code>emitter.to('user:' + id).emit(...)</code>, Redis pub/sub delivers the message to the API server, which writes it to the user's open Socket.io connection.
</details>

<details>
<summary>3. What happens if a tenant tries to send <code>room:join</code> for another building's ID?</summary>
<code>canJoinRoom</code> runs inside <code>db.$tx</code> and checks whether the user is the landlord, an assigned caretaker, or has an active/notice lease in that building. Because none of those match, the server replies <code>{ ok: false, error: 'Forbidden' }</code> via the Socket.io ack callback and does not join the room.
</details>

<details>
<summary>4. Why is <code>maintenance:updated</code> not sent to <code>building:&lt;id&gt;</code> even though tenants of that building may watch it?</summary>
Every tenant with an active lease in the building joins <code>building:&lt;id&gt;</code> to receive notices. Sending a request's status there would show tenant A the ids, status and timing of tenant B's requests; the only protection would be a filter in A's own JavaScript. The event goes to <code>request:&lt;id&gt;</code> (only the request's own tenants may join), <code>org:&lt;id&gt;:landlord</code> and <code>building:&lt;id&gt;:staff</code> (both joined by the server, never by the client).
</details>

<details>
<summary>5. Why does <code>apps/web/src/lib/socket.ts</code> use a dynamic <code>import('socket.io-client')</code>?</summary>
Public routes like <code>/</code> and <code>/login</code> do not connect to Socket.io. Dynamic import splits <code>socket.io-client</code> into an async chunk so unauthenticated visitors pay zero extra bytes on initial load, keeping bundle budgets small.
</details>
