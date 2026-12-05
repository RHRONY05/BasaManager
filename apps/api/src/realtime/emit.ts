import type { Server as SocketIOServer } from 'socket.io';

let ioInstance: SocketIOServer | null = null;

export function setRealtimeServer(io: SocketIOServer | null): void {
  ioInstance = io;
}

export function getRealtimeServer(): SocketIOServer | null {
  return ioInstance;
}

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
  const userRoom = `user:${userId}`;
  const target = options?.exceptFamilyId
    ? ioInstance.in(userRoom).except(`family:${options.exceptFamilyId}`)
    : ioInstance.in(userRoom);
  target.emit('session:revoked', {});
  await target.disconnectSockets(true);
}

/**
 * Re-joins or leaves building rooms for all open sockets of a caretaker user.
 */
export async function updateCaretakerBuildingRooms(
  userId: string,
  newBuildingIds: string[],
  allOrgBuildingIds: string[],
): Promise<void> {
  if (!ioInstance) return;
  const userRoom = `user:${userId}`;
  const leaveRooms = allOrgBuildingIds
    .filter((id) => !newBuildingIds.includes(id))
    .map((id) => `building:${id}`);
  const joinRooms = newBuildingIds.map((id) => `building:${id}`);

  if (leaveRooms.length > 0) {
    await ioInstance.in(userRoom).socketsLeave(leaveRooms);
  }
  if (joinRooms.length > 0) {
    await ioInstance.in(userRoom).socketsJoin(joinRooms);
  }
}

/**
 * Emits `notice:posted` to every connected socket in the building room after a notice is committed.
 */
export function emitNoticePosted(buildingId: string, noticeId: string): void {
  if (!ioInstance) return;
  ioInstance.to(`building:${buildingId}`).emit('notice:posted', { noticeId });
}

/**
 * Removes all sockets of a user from an organisation room when their membership is revoked/removed.
 */
export async function leaveOrgRoom(userId: string, orgId: string): Promise<void> {
  if (!ioInstance) return;
  await ioInstance.in(`user:${userId}`).socketsLeave(`org:${orgId}`);
}

export interface MaintenanceUpdatedPayload {
  requestId: string;
  buildingId: string;
  status: string;
  eventId: string;
}

/**
 * Emits maintenance:updated to the request room and its building room after commit.
 */
export function emitMaintenanceUpdated(payload: MaintenanceUpdatedPayload): void {
  if (!ioInstance) return;
  ioInstance
    .to(`request:${payload.requestId}`)
    .to(`building:${payload.buildingId}`)
    .emit('maintenance:updated', {
      requestId: payload.requestId,
      status: payload.status,
      eventId: payload.eventId,
    });
}
