import type { Server as SocketIOServer } from 'socket.io';
import { maintenanceUpdatedRooms, rooms } from '@bm/shared/realtime/rooms';

let ioInstance: SocketIOServer | null = null;

export function setRealtimeServer(io: SocketIOServer | null): void {
  ioInstance = io;
}

export function getRealtimeServer(): SocketIOServer | null {
  return ioInstance;
}

export { rooms };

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
 * Emits `notice:posted` after a notice is committed: to the shared building room (its tenants) and to the
 * building's staff room (assigned caretakers, who never sit in the tenant room). A socket in both gets it once.
 */
export function emitNoticePosted(buildingId: string, noticeId: string): void {
  if (!ioInstance) return;
  ioInstance
    .to([rooms.building(buildingId), rooms.buildingStaff(buildingId)])
    .emit('notice:posted', { noticeId });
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
 * Emits maintenance:updated after commit (rooms from `maintenanceUpdatedRooms` in @bm/shared).
 */
export function emitMaintenanceUpdated(payload: MaintenanceUpdatedPayload): void {
  if (!ioInstance) return;
  ioInstance.to(maintenanceUpdatedRooms(payload)).emit('maintenance:updated', {
    requestId: payload.requestId,
    status: payload.status,
    eventId: payload.eventId,
  });
}

/** Remembers on the socket which organisation a joined room belongs to, so a suspension can evict it later. */
export function trackOrgRoom(data: Record<string, unknown>, orgId: string, room: string): void {
  const map = (data.orgRooms ??= {}) as Record<string, string[]>;
  const list = (map[orgId] ??= []);
  if (!list.includes(room)) list.push(room);
}

/**
 * Called after an organisation is suspended: every open socket (any node, via the adapter) leaves the rooms it
 * joined for that org (org, landlord, building-staff, building and request rooms). Rejoining is refused by the
 * `status = 'active'` filters in `io.ts`. Sockets stay connected so the user's other organisations keep working.
 */
export async function leaveOrgRooms(orgId: string): Promise<void> {
  if (!ioInstance) return;
  const sockets = await ioInstance.fetchSockets();
  for (const socket of sockets) {
    const tracked = (socket.data as { orgRooms?: Record<string, string[]> } | undefined)?.orgRooms?.[orgId];
    if (!tracked) continue;
    for (const room of tracked) socket.leave(room);
  }
}
