import { describe, expect, it } from 'vitest';
import { maintenanceUpdatedRooms, rooms, staffRooms } from './rooms';

describe('realtime rooms', () => {
  it('builds the documented room names', () => {
    expect(rooms.user('u1')).toBe('user:u1');
    expect(rooms.org('o1')).toBe('org:o1');
    expect(rooms.orgLandlord('o1')).toBe('org:o1:landlord');
    expect(rooms.building('b1')).toBe('building:b1');
    expect(rooms.buildingStaff('b1')).toBe('building:b1:staff');
    expect(rooms.request('r1')).toBe('request:r1');
  });

  it('maintenanceUpdatedRooms never includes the shared building or plain org room', () => {
    const list = maintenanceUpdatedRooms({ orgId: 'o1', requestId: 'r1', buildingId: 'b1' });
    expect(list).toEqual(['request:r1', 'org:o1:landlord', 'building:b1:staff']);
    expect(list).not.toContain('building:b1');
    expect(list).not.toContain('org:o1');
  });

  it('staffRooms is landlord plus building staff, or landlord only without a building', () => {
    expect(staffRooms('o1', 'b1')).toEqual(['org:o1:landlord', 'building:b1:staff']);
    expect(staffRooms('o1', undefined)).toEqual(['org:o1:landlord']);
  });
});
