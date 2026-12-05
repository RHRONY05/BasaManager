import type { Server as SocketIOServer } from 'socket.io';

let ioInstance: SocketIOServer | null = null;

export function setRealtimeServer(io: SocketIOServer | null): void {
  ioInstance = io;
}

export function getRealtimeServer(): SocketIOServer | null {
  return ioInstance;
}

/**
 * Socket.io room names. `building:<id>` is shared by tenants and staff (notices only); the `:staff` and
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

export interface EmitSessionRevokedOptions {
  onlyFamilyId?: string;
  exceptFamilyId?: string;
}

/**
 * Emits session:revoked to connected sockets of the specified user (or session family) and disconnects them.
 */
export async function emitSessionRevoked(userId: string, options?: EmitSessionRevokedOptions): Promise<void> {
  if (!ioInstance) return;
  if (options?.onlyFamilyId) {
    const familyRoom = `family:${options.onlyFamilyId}`;
    ioInstance.in(familyRoom).emit('session:revoked', {});
    await ioInstance.in(familyRoom).disconnectSockets(true);
    return;
  }
  const userRoom = rooms.user(userId);
  const target = options?.exceptFamilyId
    ? ioInstance.in(userRoom).except(`family:${options.exceptFamilyId}`)
    : ioInstance.in(userRoom);
  target.emit('session:revoked', {});
  await target.disconnectSockets(true);
}

/**
 * Removes every open socket of a user from the given building rooms (shared + staff) and request rooms.
 * Called when the user loses access to them (caretaker unassigned, lease ended); `canJoinRoom` refuses a rejoin.
 */
export async function leaveBuildingRooms(
  userId: string,
  buildingIds: string[],
  requestIds: string[] = [],
): Promise<void> {
  if (!ioInstance) return;
  const leave = [
    ...buildingIds.flatMap((id) => [rooms.building(id), rooms.buildingStaff(id)]),
    ...requestIds.map((id) => rooms.request(id)),
  ];
  if (leave.length > 0) {
    await ioInstance.in(rooms.user(userId)).socketsLeave(leave);
  }
}

/**
 * Re-joins or leaves building rooms for all open sockets of a caretaker after their assignments change.
 * Sockets leave the shared and staff rooms of every removed building plus the request rooms inside them,
 * and join the shared and staff rooms of every assigned building.
 */
export async function updateCaretakerBuildingRooms(
  userId: string,
  newBuildingIds: string[],
  removedBuildingIds: string[],
  removedRequestIds: string[] = [],
): Promise<void> {
  if (!ioInstance) return;
  await leaveBuildingRooms(
    userId,
    removedBuildingIds.filter((id) => !newBuildingIds.includes(id)),
    removedRequestIds,
  );
  const joinRooms = newBuildingIds.flatMap((id) => [rooms.building(id), rooms.buildingStaff(id)]);
  if (joinRooms.length > 0) {
    await ioInstance.in(rooms.user(userId)).socketsJoin(joinRooms);
  }
}

/**
 * Emits `notice:posted` to every connected socket in the building room after a notice is committed.
 * The shared building room is right here: tenants of the building and its staff all see the notice.
 */
export function emitNoticePosted(buildingId: string, noticeId: string): void {
  if (!ioInstance) return;
  ioInstance.to(rooms.building(buildingId)).emit('notice:posted', { noticeId });
}

/**
 * Removes all sockets of a user from an organisation's rooms when their membership is revoked/removed.
 */
export async function leaveOrgRoom(userId: string, orgId: string): Promise<void> {
  if (!ioInstance) return;
  await ioInstance.in(rooms.user(userId)).socketsLeave([rooms.org(orgId), rooms.orgLandlord(orgId)]);
}

export interface MaintenanceUpdatedPayload {
  orgId: string;
  requestId: string;
  buildingId: string;
  status: string;
  eventId: string;
}

/**
 * The rooms that receive `maintenance:updated`: the request room (its tenant(s) and open drawers), the org's
 * landlord room and the building's staff room. Never the shared `building:<id>` room, which other tenants join.
 */
export function maintenanceUpdatedRooms(
  p: Pick<MaintenanceUpdatedPayload, 'orgId' | 'requestId' | 'buildingId'>,
): string[] {
  return [rooms.request(p.requestId), rooms.orgLandlord(p.orgId), rooms.buildingStaff(p.buildingId)];
}

/**
 * Emits maintenance:updated after commit (see `maintenanceUpdatedRooms`).
 */
export function emitMaintenanceUpdated(payload: MaintenanceUpdatedPayload): void {
  if (!ioInstance) return;
  ioInstance.to(maintenanceUpdatedRooms(payload)).emit('maintenance:updated', {
    requestId: payload.requestId,
    status: payload.status,
    eventId: payload.eventId,
  });
}
