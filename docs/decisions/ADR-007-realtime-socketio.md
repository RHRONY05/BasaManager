# ADR-007: Real-time updates with Socket.io and the Redis adapter

- **Status:** accepted (planning, 2026-11-07; built in task V11)
- **Deciders:** Rony (owner) with the planning agent

## Context

Maintenance requests, notifications and bill changes should appear without a page refresh, for the right people only.

## Options considered

| Option                                                  | For                                                                               | Against                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------ |
| Polling                                                 | Simplest                                                                          | Wasteful, slow to feel live                      |
| Server-sent events                                      | Simple one-way                                                                    | No rooms; reconnect handling by hand             |
| **Socket.io** with rooms and the Redis adapter (chosen) | Rooms per user, org, building and request; works across more than one API process | Another connection type to authenticate and test |

## Decision

The handshake is authenticated from the access cookie (and the session is checked in Postgres). Clients join rooms per user, organisation, building and maintenance request; the Redis adapter lets any process emit to a room. When access ends (move-out, session revoked) the server removes sockets from rooms.

## Consequences

- Rooms are an access-control list: joining one must re-check permission.
- A realtime event is a hint to refetch; the REST API stays the source of truth.

## Where to see it

[Real-time with Socket.io](/concepts/realtime-socketio), `apps/api/src/realtime/`.
