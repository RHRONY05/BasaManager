/**
 * Socket.io room names, shared by the API (joins and emits) and the worker (Redis emitter) so the two
 * can never drift. `building:<id>` is shared by tenants and staff (notices only); the `:staff` and
 * `:landlord` rooms are joined by the server on connect, never through `room:join` (04-API.md "Socket events").
 */
export const rooms = {
  user: (userId: string) => `user:${userId}`,
  org: (orgId: string) => `org:${orgId}`,
  orgLandlord: (orgId: string) => `org:${orgId}:landlord`,
  building: (buildingId: string) => `building:${buildingId}`,
  buildingStaff: (buildingId: string) => `building:${buildingId}:staff`,
  request: (requestId: string) => `request:${requestId}`,
};

/**
 * The rooms that receive `maintenance:updated`: the request room (its tenant(s) and open drawers), the org's
 * landlord room and the building's staff room. Never the shared `building:<id>` room, which other tenants join.
 */
export function maintenanceUpdatedRooms(p: {
  orgId: string;
  requestId: string;
  buildingId: string;
}): string[] {
  return [rooms.request(p.requestId), rooms.orgLandlord(p.orgId), rooms.buildingStaff(p.buildingId)];
}

/**
 * Staff rooms for a bill/payment event (#36): the org's landlords and the staff of the lease's building only.
 * Never the plain `org:<id>` room, which caretakers of every building join.
 */
export function staffRooms(orgId: string, buildingId: string | undefined): string[] {
  return buildingId
    ? [rooms.orgLandlord(orgId), rooms.buildingStaff(buildingId)]
    : [rooms.orgLandlord(orgId)];
}
