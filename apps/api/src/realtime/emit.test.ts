import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import {
  emitSessionRevoked,
  leaveOrgRoom,
  updateCaretakerBuildingRooms,
  getRealtimeServer,
  setRealtimeServer,
} from './emit';

afterEach(() => setRealtimeServer(null));

describe('realtime emit', () => {
  it('is a no-op without a server', async () => {
    expect(getRealtimeServer()).toBeNull();
    await expect(emitSessionRevoked('u1')).resolves.toBeUndefined();
    await expect(updateCaretakerBuildingRooms('u1', ['b1'], ['b1', 'b2'])).resolves.toBeUndefined();
  });

  it('emits session:revoked and disconnects the user room', async () => {
    const emit = vi.fn();
    const disconnectSockets = vi.fn().mockResolvedValue(undefined);
    const except = vi.fn().mockReturnValue({ emit, disconnectSockets });
    const io = { in: vi.fn().mockReturnValue({ emit, disconnectSockets, except }) } as unknown as Server;
    setRealtimeServer(io);
    expect(getRealtimeServer()).toBe(io);

    await emitSessionRevoked('u1');
    expect(io.in).toHaveBeenCalledWith('user:u1');
    expect(emit).toHaveBeenCalledWith('session:revoked', {});
    expect(disconnectSockets).toHaveBeenCalledWith(true);

    await emitSessionRevoked('u1', { exceptFamilyId: 'fam-keep' });
    expect(except).toHaveBeenCalledWith('family:fam-keep');

    await emitSessionRevoked('u1', { onlyFamilyId: 'fam-drop' });
    expect(io.in).toHaveBeenCalledWith('family:fam-drop');
  });

  it('joins and leaves building rooms for caretaker user sockets', async () => {
    const socketsLeave = vi.fn().mockResolvedValue(undefined);
    const socketsJoin = vi.fn().mockResolvedValue(undefined);
    const io = { in: vi.fn().mockReturnValue({ socketsLeave, socketsJoin }) } as unknown as Server;
    setRealtimeServer(io);

    await updateCaretakerBuildingRooms('u1', ['b2'], ['b1', 'b2', 'b3']);
    expect(io.in).toHaveBeenCalledWith('user:u1');
    expect(socketsLeave).toHaveBeenCalledWith(['building:b1', 'building:b3']);
    expect(socketsJoin).toHaveBeenCalledWith(['building:b2']);
  });

  it('removes user sockets from an org room via leaveOrgRoom', async () => {
    const socketsLeave = vi.fn().mockResolvedValue(undefined);
    const io = { in: vi.fn().mockReturnValue({ socketsLeave }) } as unknown as Server;
    setRealtimeServer(io);

    await leaveOrgRoom('u1', 'org-1');
    expect(io.in).toHaveBeenCalledWith('user:u1');
    expect(socketsLeave).toHaveBeenCalledWith('org:org-1');
  });
});
