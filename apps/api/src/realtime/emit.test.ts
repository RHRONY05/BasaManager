import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Server } from 'socket.io';
import {
  emitMaintenanceUpdated,
  emitNoticePosted,
  emitSessionRevoked,
  leaveBuildingRooms,
  leaveOrgRoom,
  leaveOrgRooms,
  trackOrgRoom,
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

  it('#40: joins and leaves building, staff and request rooms for caretaker user sockets', async () => {
    const socketsLeave = vi.fn().mockResolvedValue(undefined);
    const socketsJoin = vi.fn().mockResolvedValue(undefined);
    const io = { in: vi.fn().mockReturnValue({ socketsLeave, socketsJoin }) } as unknown as Server;
    setRealtimeServer(io);

    await updateCaretakerBuildingRooms('u1', ['b2'], ['b1', 'b2', 'b3'], ['r1', 'r2']);
    expect(io.in).toHaveBeenCalledWith('user:u1');
    expect(socketsLeave).toHaveBeenCalledWith([
      'building:b1',
      'building:b1:staff',
      'building:b3',
      'building:b3:staff',
      'request:r1',
      'request:r2',
    ]);
    expect(socketsJoin).toHaveBeenCalledWith(['building:b2', 'building:b2:staff']);
  });

  it('#40: leaveBuildingRooms removes a user from building and request rooms (lease end)', async () => {
    const socketsLeave = vi.fn().mockResolvedValue(undefined);
    const io = { in: vi.fn().mockReturnValue({ socketsLeave }) } as unknown as Server;
    setRealtimeServer(io);

    await leaveBuildingRooms('u1', ['b1'], ['r1']);
    expect(io.in).toHaveBeenCalledWith('user:u1');
    expect(socketsLeave).toHaveBeenCalledWith(['building:b1', 'building:b1:staff', 'request:r1']);

    socketsLeave.mockClear();
    await leaveBuildingRooms('u1', []);
    expect(socketsLeave).not.toHaveBeenCalled();
  });

  it('removes user sockets from the org rooms via leaveOrgRoom', async () => {
    const socketsLeave = vi.fn().mockResolvedValue(undefined);
    const io = { in: vi.fn().mockReturnValue({ socketsLeave }) } as unknown as Server;
    setRealtimeServer(io);

    await leaveOrgRoom('u1', 'org-1');
    expect(io.in).toHaveBeenCalledWith('user:u1');
    expect(socketsLeave).toHaveBeenCalledWith(['org:org-1', 'org:org-1:landlord']);
  });

  it('#36: maintenance:updated goes to the request, landlord and building-staff rooms, never building:<id>', () => {
    const emit = vi.fn();
    const to = vi.fn().mockReturnValue({ emit });
    setRealtimeServer({ to } as unknown as Server);

    emitMaintenanceUpdated({
      orgId: 'org-1',
      requestId: 'req-1',
      buildingId: 'b1',
      status: 'assigned',
      eventId: 'evt-1',
    });
    expect(to).toHaveBeenCalledTimes(1);
    const rooms = to.mock.calls[0]![0] as string[];
    expect(rooms).toEqual(['request:req-1', 'org:org-1:landlord', 'building:b1:staff']);
    expect(rooms).not.toContain('building:b1');
    expect(rooms).not.toContain('org:org-1');
    expect(emit).toHaveBeenCalledWith('maintenance:updated', {
      requestId: 'req-1',
      status: 'assigned',
      eventId: 'evt-1',
    });
  });

  it('notice:posted goes to the shared building room and the building staff room', () => {
    const emit = vi.fn();
    const to = vi.fn().mockReturnValue({ emit });
    setRealtimeServer({ to } as unknown as Server);

    emitNoticePosted('b1', 'n1');
    expect(to).toHaveBeenCalledWith(['building:b1', 'building:b1:staff']);
    expect(emit).toHaveBeenCalledWith('notice:posted', { noticeId: 'n1' });
  });

  it('review S3: leaveOrgRooms makes only the sockets that joined rooms of that org leave exactly those rooms', async () => {
    const mk = (orgRooms: Record<string, string[]>) => ({ data: { orgRooms }, leave: vi.fn() });
    const a: Record<string, unknown> = {};
    trackOrgRoom(a, 'org-1', 'org:org-1');
    trackOrgRoom(a, 'org-1', 'org:org-1'); // no duplicates
    trackOrgRoom(a, 'org-1', 'building:b1');
    trackOrgRoom(a, 'org-2', 'org:org-2');
    expect(a.orgRooms).toEqual({ 'org-1': ['org:org-1', 'building:b1'], 'org-2': ['org:org-2'] });

    const s1 = mk({ 'org-1': ['org:org-1', 'building:b1'], 'org-2': ['org:org-2'] });
    const s2 = mk({ 'org-2': ['org:org-2'] });
    const s3 = { data: {}, leave: vi.fn() };
    setRealtimeServer({ fetchSockets: vi.fn().mockResolvedValue([s1, s2, s3]) } as unknown as Server);

    await leaveOrgRooms('org-1');
    expect(s1.leave.mock.calls.map((c) => c[0])).toEqual(['org:org-1', 'building:b1']);
    expect(s2.leave).not.toHaveBeenCalled();
    expect(s3.leave).not.toHaveBeenCalled();
  });

  it('leaveOrgRooms is a no-op without a server', async () => {
    await expect(leaveOrgRooms('org-1')).resolves.toBeUndefined();
  });
});
