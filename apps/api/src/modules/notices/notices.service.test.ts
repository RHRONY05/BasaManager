import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import type { Db, TenantCtx } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { clock } from '../../lib/clock';
import { emitNoticePosted } from '../../realtime/emit';
import { NoticesService } from './notices.service';

vi.mock('../../realtime/emit', () => ({
  emitNoticePosted: vi.fn(),
}));

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const MEMBERSHIP_ID = '33333333-3333-4333-8333-333333333333';
const BUILDING_ID = '44444444-4444-4444-8444-444444444444';
const BUILDING_B_ID = '55555555-5555-4555-8555-555555555555';
const NOTICE_ID = '66666666-6666-4666-8666-666666666666';

function ctxFor(role: TenantCtx['role']): TenantCtx {
  return { orgId: ORG_ID, userId: USER_ID, role, isAdmin: false };
}

describe('NoticesService', () => {
  const mockTx = {
    building: { findFirst: vi.fn() },
    caretakerBuilding: { findMany: vi.fn(), findFirst: vi.fn() },
    leaseTenant: { findMany: vi.fn() },
    notice: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    outboxMessage: { createMany: vi.fn() },
  };

  // Partial mock supplies only the $tx method required by NoticesService.
  const mockPrisma = {
    $tx: vi.fn().mockImplementation((_ctx, fn: (tx: typeof mockTx) => unknown) => fn(mockTx)),
  } as unknown as Db;

  const service = new NoticesService(mockPrisma);

  beforeEach(() => {
    vi.clearAllMocks();
    clock.set('2026-04-01T10:00:00.000Z');
  });

  afterEach(() => {
    clock.reset();
  });

  it('returns empty list when caretaker filters by unassigned building', async () => {
    mockTx.caretakerBuilding.findMany.mockResolvedValue([{ buildingId: BUILDING_ID }]);

    const result = await service.listNotices(ctxFor('caretaker'), MEMBERSHIP_ID, {
      buildingId: BUILDING_B_ID,
    });

    expect(result).toEqual({ items: [], nextCursor: null });
    expect(mockTx.notice.findMany).not.toHaveBeenCalled();
  });

  it('scopes tenant list to live-lease buildings and formats DTOs with cursor pagination', async () => {
    const now = clock.now();
    mockTx.leaseTenant.findMany.mockResolvedValue([{ lease: { unit: { buildingId: BUILDING_ID } } }]);
    mockTx.notice.findMany.mockResolvedValue([
      {
        id: NOTICE_ID,
        orgId: ORG_ID,
        buildingId: BUILDING_ID,
        title: 'Water pump off',
        body: 'Maintenance 10am-12pm',
        pinned: true,
        expiresAt: null,
        createdBy: USER_ID,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
        building: { name: 'Rahman Villa' },
        creator: { id: USER_ID, fullName: 'Abdur Rahman' },
      },
      {
        id: '77777777-7777-4777-8777-777777777777',
        orgId: ORG_ID,
        buildingId: BUILDING_ID,
        title: 'Second notice',
        body: 'Overflow item',
        pinned: false,
        expiresAt: null,
        createdBy: USER_ID,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
        building: { name: 'Rahman Villa' },
        creator: { id: USER_ID, fullName: 'Abdur Rahman' },
      },
    ]);

    const result = await service.listNotices(ctxFor('tenant'), MEMBERSHIP_ID, { limit: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: NOTICE_ID,
      buildingName: 'Rahman Villa',
      pinned: true,
      expiresAt: null,
      createdBy: { id: USER_ID, fullName: 'Abdur Rahman' },
    });
    expect(result.nextCursor).toBe(NOTICE_ID);
  });

  it('uses keyset cursor condition on pinned and unpinned cursor notices', async () => {
    const t = clock.now();
    mockTx.notice.findFirst.mockResolvedValueOnce({ id: NOTICE_ID, pinned: true, createdAt: t });
    mockTx.notice.findMany.mockResolvedValueOnce([]);

    await service.listNotices(ctxFor('landlord'), MEMBERSHIP_ID, { cursor: NOTICE_ID, limit: 10 });
    expect(mockTx.notice.findMany).toHaveBeenCalledTimes(1);

    mockTx.notice.findFirst.mockResolvedValueOnce(null);
    const missingCursorRes = await service.listNotices(ctxFor('landlord'), MEMBERSHIP_ID, {
      cursor: NOTICE_ID,
    });
    expect(missingCursorRes).toEqual({ items: [], nextCursor: null });
  });

  it('creates notice, queues single notice.posted outbox message in same tx, and emits realtime after commit', async () => {
    const now = clock.now();
    mockTx.building.findFirst.mockResolvedValue({ id: BUILDING_ID, name: 'Rahman Villa' });
    mockTx.notice.create.mockResolvedValue({
      id: NOTICE_ID,
      orgId: ORG_ID,
      buildingId: BUILDING_ID,
      title: 'Lift work',
      body: 'Friday morning',
      pinned: true,
      expiresAt: new Date('2026-04-05T10:00:00.000Z'),
      createdBy: USER_ID,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      building: { name: 'Rahman Villa' },
      creator: { id: USER_ID, fullName: 'Abdur Rahman' },
    });

    const created = await service.createNotice(ctxFor('landlord'), MEMBERSHIP_ID, {
      buildingId: BUILDING_ID,
      title: 'Lift work',
      body: 'Friday morning',
      pinned: true,
      expiresAt: '2026-04-05T10:00:00.000Z',
    });

    expect(created.id).toBe(NOTICE_ID);
    expect(mockTx.outboxMessage.createMany).toHaveBeenCalledWith({
      data: [
        {
          orgId: ORG_ID,
          type: 'notice.posted',
          payload: {
            noticeId: NOTICE_ID,
            buildingId: BUILDING_ID,
            buildingName: 'Rahman Villa',
            title: 'Lift work',
            body: 'Friday morning',
          },
        },
      ],
    });
    expect(emitNoticePosted).toHaveBeenCalledWith(BUILDING_ID, NOTICE_ID);
  });

  it('rejects past expiresAt against clock.now() with VALIDATION_FAILED', async () => {
    await expect(
      service.createNotice(ctxFor('landlord'), MEMBERSHIP_ID, {
        buildingId: BUILDING_ID,
        title: 'Past notice',
        body: 'Already expired',
        pinned: false,
        expiresAt: '2026-04-01T09:59:59.000Z',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('allows assigned caretaker to edit notice and hides unassigned notices as 404', async () => {
    const now = clock.now();
    mockTx.notice.findFirst.mockResolvedValue({ id: NOTICE_ID, buildingId: BUILDING_ID });
    mockTx.caretakerBuilding.findFirst.mockResolvedValueOnce({ buildingId: BUILDING_ID });
    mockTx.notice.update.mockResolvedValue({
      id: NOTICE_ID,
      orgId: ORG_ID,
      buildingId: BUILDING_ID,
      title: 'Updated title',
      body: 'Body',
      pinned: false,
      expiresAt: null,
      createdBy: USER_ID,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      building: { name: 'Rahman Villa' },
      creator: { id: USER_ID, fullName: 'Caretaker' },
    });

    const updated = await service.updateNotice(ctxFor('caretaker'), MEMBERSHIP_ID, NOTICE_ID, {
      title: 'Updated title',
      expiresAt: null,
    });
    expect(updated.title).toBe('Updated title');

    mockTx.caretakerBuilding.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.updateNotice(ctxFor('caretaker'), MEMBERSHIP_ID, NOTICE_ID, { title: 'Blocked' }),
    ).rejects.toThrow(ApiError);
  });

  it('enforces landlord-only soft-delete with 403 for assigned caretaker and 404 for unassigned caretaker', async () => {
    await expect(service.deleteNotice(ctxFor('tenant'), MEMBERSHIP_ID, NOTICE_ID)).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.FORBIDDEN,
    });

    mockTx.notice.findFirst.mockResolvedValue({ id: NOTICE_ID, buildingId: BUILDING_ID });
    mockTx.caretakerBuilding.findFirst.mockResolvedValueOnce({ buildingId: BUILDING_ID });
    await expect(service.deleteNotice(ctxFor('caretaker'), MEMBERSHIP_ID, NOTICE_ID)).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.FORBIDDEN,
    });

    mockTx.caretakerBuilding.findFirst.mockResolvedValueOnce(null);
    await expect(service.deleteNotice(ctxFor('caretaker'), MEMBERSHIP_ID, NOTICE_ID)).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.NOT_FOUND,
    });

    mockTx.notice.update.mockResolvedValue({ id: NOTICE_ID });
    await expect(service.deleteNotice(ctxFor('landlord'), MEMBERSHIP_ID, NOTICE_ID)).resolves.toEqual({
      deleted: true,
    });
    expect(mockTx.notice.update).toHaveBeenCalledWith({
      where: { id: NOTICE_ID },
      data: { deletedAt: clock.now() },
    });
  });
});
