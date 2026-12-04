import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { NotificationsController } from './notifications.controller';
import type { NotificationsService } from './notifications.service';

function makeRes(validated: Record<string, unknown> = {}) {
  return {
    locals: { validated },
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

describe('NotificationsController', () => {
  it('listNotifications returns enveloped items and page.nextCursor', async () => {
    const svc = {
      listNotifications: vi.fn().mockResolvedValue({
        items: [{ id: 'n1' }],
        nextCursor: 'n1',
      }),
    } as unknown as NotificationsService;

    const req = { user: { id: 'u1' }, query: {} } as unknown as Request;
    const res = makeRes({ query: { limit: 10 } });
    const next = vi.fn();

    await new NotificationsController(svc).listNotifications(req, res, next);
    expect(svc.listNotifications).toHaveBeenCalledWith('u1', { limit: 10 });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      data: [{ id: 'n1' }],
      page: { nextCursor: 'n1' },
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('getUnreadCount returns unread count envelope', async () => {
    const svc = {
      getUnreadCount: vi.fn().mockResolvedValue({ count: 3 }),
    } as unknown as NotificationsService;

    const req = { user: { id: 'u1' } } as unknown as Request;
    const res = makeRes();
    const next = vi.fn();

    await new NotificationsController(svc).getUnreadCount(req, res, next);
    expect(svc.getUnreadCount).toHaveBeenCalledWith('u1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ data: { count: 3 } });
  });

  it('markRead passes userId and validated id', async () => {
    const svc = {
      markRead: vi.fn().mockResolvedValue({ id: 'n1', readAt: '2026-04-01T00:00:00.000Z' }),
    } as unknown as NotificationsService;

    const req = { user: { id: 'u1' }, params: { id: 'raw' } } as unknown as Request;
    const res = makeRes({ params: { id: 'n1' } });
    const next = vi.fn();

    await new NotificationsController(svc).markRead(req, res, next);
    expect(svc.markRead).toHaveBeenCalledWith('u1', 'n1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'n1', readAt: '2026-04-01T00:00:00.000Z' } });
  });

  it('markAllRead returns updated count', async () => {
    const svc = {
      markAllRead: vi.fn().mockResolvedValue({ updated: 5 }),
    } as unknown as NotificationsService;

    const req = { user: { id: 'u1' } } as unknown as Request;
    const res = makeRes();

    await new NotificationsController(svc).markAllRead(req, res, vi.fn());
    expect(svc.markAllRead).toHaveBeenCalledWith('u1');
    expect(res.json).toHaveBeenCalledWith({ data: { updated: 5 } });
  });

  it('getPreferences and updatePreferences forward data', async () => {
    const prefs = [{ type: 'bill.issued', inApp: true, email: false, push: true, locked: false }];
    const svc = {
      getPreferences: vi.fn().mockResolvedValue(prefs),
      updatePreferences: vi.fn().mockResolvedValue(prefs),
    } as unknown as NotificationsService;

    const ctrl = new NotificationsController(svc);
    const req = { user: { id: 'u1' }, body: {} } as unknown as Request;

    const resGet = makeRes();
    await ctrl.getPreferences(req, resGet, vi.fn());
    expect(svc.getPreferences).toHaveBeenCalledWith('u1');
    expect(resGet.json).toHaveBeenCalledWith({ data: prefs });

    const body = { preferences: [{ type: 'bill.issued', channel: 'email', enabled: false }] };
    const resPut = makeRes({ body });
    await ctrl.updatePreferences(req, resPut, vi.fn());
    expect(svc.updatePreferences).toHaveBeenCalledWith('u1', body);
    expect(resPut.json).toHaveBeenCalledWith({ data: prefs });
  });

  it('upsertPushSubscription returns 201 with user-agent and deletePushSubscription returns 200', async () => {
    const sub = { id: 'sub1', endpoint: 'https://push.test/1', createdAt: '2026-04-01T00:00:00.000Z' };
    const svc = {
      upsertPushSubscription: vi.fn().mockResolvedValue(sub),
      deletePushSubscription: vi.fn().mockResolvedValue({ deleted: true }),
    } as unknown as NotificationsService;

    const ctrl = new NotificationsController(svc);
    const req = {
      user: { id: 'u1' },
      headers: { 'user-agent': 'TestBrowser/1.0' },
      body: {},
    } as unknown as Request;

    const subBody = { endpoint: 'https://push.test/1', keys: { p256dh: 'p', auth: 'a' } };
    const resPost = makeRes({ body: subBody });
    await ctrl.upsertPushSubscription(req, resPost, vi.fn());
    expect(svc.upsertPushSubscription).toHaveBeenCalledWith('u1', subBody, 'TestBrowser/1.0');
    expect(resPost.status).toHaveBeenCalledWith(201);
    expect(resPost.json).toHaveBeenCalledWith({ data: sub });

    const delBody = { endpoint: 'https://push.test/1' };
    const resDel = makeRes({ body: delBody });
    await ctrl.deletePushSubscription(req, resDel, vi.fn());
    expect(svc.deletePushSubscription).toHaveBeenCalledWith('u1', 'https://push.test/1');
    expect(resDel.status).toHaveBeenCalledWith(200);
    expect(resDel.json).toHaveBeenCalledWith({ data: { deleted: true } });
  });

  it('forwards errors to next across all handlers', async () => {
    const err = new Error('boom');
    const handlers = [
      'listNotifications',
      'getUnreadCount',
      'markRead',
      'markAllRead',
      'getPreferences',
      'updatePreferences',
      'upsertPushSubscription',
      'deletePushSubscription',
    ] as const;

    for (const h of handlers) {
      const svc = { [h]: vi.fn().mockRejectedValue(err) } as unknown as NotificationsService;
      const req = {
        user: { id: 'u1' },
        params: { id: 'n1' },
        query: {},
        body: { endpoint: 'https://push.test/1' },
        headers: {},
      } as unknown as Request;
      const next = vi.fn();
      await new NotificationsController(svc)[h](req, makeRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    }
  });
});
