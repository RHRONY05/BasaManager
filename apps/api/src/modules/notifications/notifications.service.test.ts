import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { NOTIFICATION_TYPES } from '@bm/shared/notifications';
import type { Db } from '../../config/db';
import { clock } from '../../lib/clock';
import { NotificationsService } from './notifications.service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const NOTIF_1 = '22222222-2222-4222-8222-222222222221';
const NOTIF_2 = '22222222-2222-4222-8222-222222222222';
const NOTIF_3 = '22222222-2222-4222-8222-222222222223';

function makeRow(id: string, createdAt: Date, readAt: Date | null = null) {
  return {
    id,
    orgId: null,
    userId: USER_ID,
    type: 'bill.issued',
    title: `Title ${id}`,
    body: 'Body text',
    link: '/bills',
    readAt,
    createdAt,
    updatedAt: createdAt,
  };
}

describe('NotificationsService', () => {
  beforeEach(() => {
    clock.reset();
    vi.clearAllMocks();
  });

  afterEach(() => {
    clock.reset();
  });

  describe('listNotifications', () => {
    it('queries inside $tx({ orgId: null, userId, role: null }) and sets nextCursor when hasMore', async () => {
      const t1 = new Date('2026-03-03T10:00:00.000Z');
      const t2 = new Date('2026-03-02T10:00:00.000Z');
      const t3 = new Date('2026-03-01T10:00:00.000Z');

      const findMany = vi
        .fn()
        .mockResolvedValue([makeRow(NOTIF_1, t1), makeRow(NOTIF_2, t2), makeRow(NOTIF_3, t3)]);
      const mockDb = {
        $tx: vi.fn().mockImplementation(async (ctx, fn) => {
          expect(ctx).toEqual({ orgId: null, userId: USER_ID, role: null });
          return fn({ notification: { findMany } });
        }),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.listNotifications(USER_ID, { limit: 2 });

      expect(findMany).toHaveBeenCalledWith({
        where: { userId: USER_ID },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 3,
      });
      expect(res.items).toHaveLength(2);
      expect(res.items[0]!.id).toBe(NOTIF_1);
      expect(res.items[0]!.createdAt).toBe(t1.toISOString());
      expect(res.items[0]!.readAt).toBeNull();
      expect(res.nextCursor).toBe(NOTIF_2);
    });

    it('uses (createdAt, id) < (cursor.createdAt, cursor.id) when cursor exists and returns null when no more rows', async () => {
      const cursorTime = new Date('2026-03-02T10:00:00.000Z');
      const findFirst = vi.fn().mockResolvedValue({ id: NOTIF_2, createdAt: cursorTime });
      const findMany = vi.fn().mockResolvedValue([makeRow(NOTIF_3, new Date('2026-03-01T10:00:00.000Z'))]);

      const mockDb = {
        $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn({ notification: { findFirst, findMany } })),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.listNotifications(USER_ID, { cursor: NOTIF_2, limit: 2 });

      expect(findFirst).toHaveBeenCalledWith({
        where: { id: NOTIF_2, userId: USER_ID },
        select: { id: true, createdAt: true },
      });
      expect(findMany).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          OR: [{ createdAt: { lt: cursorTime } }, { createdAt: cursorTime, id: { lt: NOTIF_2 } }],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 3,
      });
      expect(res.items).toHaveLength(1);
      expect(res.nextCursor).toBeNull();
    });

    it('returns empty list when cursor item is not found', async () => {
      const findFirst = vi.fn().mockResolvedValue(null);
      const findMany = vi.fn();

      const mockDb = {
        $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn({ notification: { findFirst, findMany } })),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.listNotifications(USER_ID, { cursor: NOTIF_2, limit: 10 });

      expect(findMany).not.toHaveBeenCalled();
      expect(res).toEqual({ items: [], nextCursor: null });
    });
  });

  describe('getUnreadCount', () => {
    it('counts readAt: null inside user-scoped $tx', async () => {
      const count = vi.fn().mockResolvedValue(4);
      const mockDb = {
        $tx: vi.fn().mockImplementation(async (ctx, fn) => {
          expect(ctx).toEqual({ orgId: null, userId: USER_ID, role: null });
          return fn({ notification: { count } });
        }),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.getUnreadCount(USER_ID);
      expect(count).toHaveBeenCalledWith({ where: { userId: USER_ID, readAt: null } });
      expect(res).toEqual({ count: 4 });
    });
  });

  describe('markRead', () => {
    it('sets readAt to clock.now() when unread', async () => {
      const now = new Date('2026-04-01T12:00:00.000Z');
      clock.set(now);
      const existing = makeRow(NOTIF_1, new Date('2026-04-01T10:00:00.000Z'), null);
      const updated = { ...existing, readAt: now };

      const findFirst = vi.fn().mockResolvedValue(existing);
      const update = vi.fn().mockResolvedValue(updated);
      const mockDb = {
        $tx: vi.fn().mockImplementation(async (ctx, fn) => {
          expect(ctx).toEqual({ orgId: null, userId: USER_ID, role: null });
          return fn({ notification: { findFirst, update } });
        }),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.markRead(USER_ID, NOTIF_1);
      expect(update).toHaveBeenCalledWith({ where: { id: NOTIF_1 }, data: { readAt: now } });
      expect(res.readAt).toBe(now.toISOString());
    });

    it('preserves existing readAt when already read', async () => {
      const earlier = new Date('2026-04-01T11:00:00.000Z');
      const existing = makeRow(NOTIF_1, new Date('2026-04-01T10:00:00.000Z'), earlier);
      const findFirst = vi.fn().mockResolvedValue(existing);
      const update = vi.fn();

      const mockDb = {
        $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn({ notification: { findFirst, update } })),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.markRead(USER_ID, NOTIF_1);
      expect(update).not.toHaveBeenCalled();
      expect(res.readAt).toBe(earlier.toISOString());
    });

    it('throws NOT_FOUND when notification does not exist for user', async () => {
      const findFirst = vi.fn().mockResolvedValue(null);
      const mockDb = {
        $tx: vi.fn().mockImplementation(async (_ctx, fn) => fn({ notification: { findFirst } })),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      await expect(service.markRead(USER_ID, NOTIF_1)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });
  });

  describe('markAllRead', () => {
    it('updates all unread notifications for the user', async () => {
      const now = new Date('2026-04-01T12:00:00.000Z');
      clock.set(now);
      const updateMany = vi.fn().mockResolvedValue({ count: 7 });
      const mockDb = {
        $tx: vi.fn().mockImplementation(async (ctx, fn) => {
          expect(ctx).toEqual({ orgId: null, userId: USER_ID, role: null });
          return fn({ notification: { updateMany } });
        }),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.markAllRead(USER_ID);
      expect(updateMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, readAt: null },
        data: { readAt: now },
      });
      expect(res).toEqual({ updated: 7 });
    });
  });

  describe('preferences', () => {
    it('returns merged defaults for getPreferences', async () => {
      const findMany = vi
        .fn()
        .mockResolvedValue([{ userId: USER_ID, type: 'bill.issued', channel: 'email', enabled: false }]);
      const mockDb = {
        notificationPreference: { findMany },
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.getPreferences(USER_ID);
      expect(res).toHaveLength(NOTIFICATION_TYPES.length);
      expect(res.find((p) => p.type === 'bill.issued')).toEqual({
        type: 'bill.issued',
        inApp: true,
        email: false,
        push: true,
        locked: false,
      });
      expect(res.find((p) => p.type === 'user.security_alert')).toEqual({
        type: 'user.security_alert',
        inApp: true,
        email: true,
        push: false,
        locked: true,
      });
    });

    it('rejects disabling a locked notification type with VALIDATION_FAILED', async () => {
      const $transaction = vi.fn();
      const mockDb = { $transaction } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      await expect(
        service.updatePreferences(USER_ID, {
          preferences: [{ type: 'user.security_alert', channel: 'email', enabled: false }],
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        status: 400,
      });
      expect($transaction).not.toHaveBeenCalled();
    });

    it('upserts preferences inside $transaction and returns resolved preferences', async () => {
      const upsert = vi.fn().mockResolvedValue({});
      const findMany = vi
        .fn()
        .mockResolvedValue([
          { userId: USER_ID, type: 'maintenance.created', channel: 'email', enabled: true },
        ]);
      const mockDb = {
        $transaction: vi
          .fn()
          .mockImplementation(async (fn) => fn({ notificationPreference: { upsert, findMany } })),
      } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      const res = await service.updatePreferences(USER_ID, {
        preferences: [
          { type: 'maintenance.created', channel: 'email', enabled: false },
          { type: 'maintenance.created', channel: 'email', enabled: true },
        ],
      });

      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert).toHaveBeenCalledWith({
        where: {
          userId_type_channel: {
            userId: USER_ID,
            type: 'maintenance.created',
            channel: 'email',
          },
        },
        create: {
          userId: USER_ID,
          type: 'maintenance.created',
          channel: 'email',
          enabled: true,
        },
        update: {
          enabled: true,
        },
      });
      expect(res.find((p) => p.type === 'maintenance.created')?.email).toBe(true);
    });
  });

  describe('push subscriptions', () => {
    const keys = { p256dh: 'key-p256dh', auth: 'key-auth' };

    it('requires https in staging and prod, rejecting http with VALIDATION_FAILED', async () => {
      const upsert = vi.fn();
      const mockDb = { pushSubscription: { upsert } } as unknown as Db;

      for (const appEnv of ['staging', 'prod'] as const) {
        const service = new NotificationsService(mockDb, appEnv);
        await expect(
          service.upsertPushSubscription(
            USER_ID,
            { endpoint: 'http://push.example.com/sub', keys },
            'Mozilla/5.0',
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_FAILED,
          status: 400,
        });
      }
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects non-http/https protocols in dev and test', async () => {
      const upsert = vi.fn();
      const mockDb = { pushSubscription: { upsert } } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      await expect(
        service.upsertPushSubscription(USER_ID, { endpoint: 'ftp://push.example.com/sub', keys }, null),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        status: 400,
      });
      expect(upsert).not.toHaveBeenCalled();
    });

    it('allows http in dev/test and https in prod and upserts by endpoint', async () => {
      const createdAt = new Date('2026-04-01T12:00:00.000Z');
      const upsert = vi.fn().mockResolvedValue({
        id: NOTIF_1,
        endpoint: 'http://localhost:9000/push',
        createdAt,
      });
      const mockDb = { pushSubscription: { upsert } } as unknown as Db;

      const testSvc = new NotificationsService(mockDb, 'test');
      const res = await testSvc.upsertPushSubscription(
        USER_ID,
        { endpoint: 'http://localhost:9000/push', keys },
        'Chrome',
      );
      expect(res).toEqual({
        id: NOTIF_1,
        endpoint: 'http://localhost:9000/push',
        createdAt: createdAt.toISOString(),
      });
      expect(upsert).toHaveBeenCalledWith({
        where: { endpoint: 'http://localhost:9000/push' },
        create: {
          userId: USER_ID,
          endpoint: 'http://localhost:9000/push',
          p256dh: keys.p256dh,
          auth: keys.auth,
          userAgent: 'Chrome',
        },
        update: {
          userId: USER_ID,
          p256dh: keys.p256dh,
          auth: keys.auth,
          userAgent: 'Chrome',
        },
        select: { id: true, endpoint: true, createdAt: true },
      });

      const prodSvc = new NotificationsService(mockDb, 'prod');
      await prodSvc.upsertPushSubscription(USER_ID, { endpoint: 'https://push.example.com/sub', keys }, null);
      expect(upsert).toHaveBeenCalledTimes(2);
    });

    it('deletePushSubscription scopes by both endpoint and userId', async () => {
      const deleteMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
      const mockDb = { pushSubscription: { deleteMany } } as unknown as Db;

      const service = new NotificationsService(mockDb, 'test');
      expect(await service.deletePushSubscription(USER_ID, 'https://push.example.com/1')).toEqual({
        deleted: true,
      });
      expect(deleteMany).toHaveBeenCalledWith({
        where: { endpoint: 'https://push.example.com/1', userId: USER_ID },
      });
      expect(await service.deletePushSubscription(USER_ID, 'https://push.example.com/other')).toEqual({
        deleted: false,
      });
    });
  });
});
