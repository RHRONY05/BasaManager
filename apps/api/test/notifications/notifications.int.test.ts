import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ErrorCode } from '@bm/shared/errors';
import { DEFAULT_NOTIFICATION_PREFERENCES, NOTIFICATION_TYPES } from '@bm/shared/notifications';
import { createPrisma, type Db } from '../../src/config/db';
import { NotificationsService } from '../../src/modules/notifications/notifications.service';
import { clock } from '../../src/lib/clock';
import { createQueryCounter } from '../../../../tests/helpers/queryCounter';
import { appUrl, workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import { makeOrg } from '../helpers/factories';
import {
  buildTestApp,
  resetAll,
  newAgent,
  insertUser,
  loginAs,
  type TestCtx,
  type TestAgent,
} from '../helpers/auth';

const MISSING_UUID = '00000000-0000-4000-8000-000000000000';

describe('V11: notifications, preferences, push subscriptions & outbox atomicity', () => {
  let ctx: TestCtx;
  let userA: { id: string; email: string; password: string };
  let userB: { id: string; email: string; password: string };
  let agentA: TestAgent;
  let agentB: TestAgent;

  beforeAll(() => {
    ctx = buildTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetAll(ctx);
    userA = await insertUser({ fullName: 'User A' });
    userB = await insertUser({ fullName: 'User B' });
    agentA = await loginAs(newAgent(ctx), userA.email, userA.password);
    agentB = await loginAs(newAgent(ctx), userB.email, userB.password);
  });

  async function insertNotification(o: {
    userId: string;
    orgId?: string | null;
    type?: string;
    title?: string;
    body?: string | null;
    link?: string | null;
    readAt?: Date | null;
    createdAt?: Date;
    id?: string;
  }): Promise<string> {
    const id = o.id ?? randomUUID();
    const createdAt = o.createdAt ?? new Date();
    await q(
      `insert into notifications (id, org_id, user_id, type, title, body, link, read_at, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        o.orgId ?? null,
        o.userId,
        o.type ?? 'bill.issued',
        o.title ?? 'Bill issued',
        o.body ?? 'Your monthly bill is ready',
        o.link ?? '/bills',
        o.readAt ?? null,
        createdAt,
      ],
    );
    return id;
  }

  describe('authentication', () => {
    it('returns 401 UNAUTHENTICATED when signed out', async () => {
      const anon = newAgent(ctx);
      const checks = [
        anon.get('/api/notifications'),
        anon.get('/api/notifications/unread-count'),
        anon.post(`/api/notifications/${MISSING_UUID}/read`).send({}),
        anon.post('/api/notifications/read-all').send({}),
        anon.get('/api/notification-preferences'),
        anon.put('/api/notification-preferences').send({
          preferences: [{ type: 'bill.issued', channel: 'email', enabled: false }],
        }),
        anon.post('/api/push/subscriptions').send({
          endpoint: 'https://push.example.com/1',
          keys: { p256dh: 'p', auth: 'a' },
        }),
        anon.delete('/api/push/subscriptions').send({
          endpoint: 'https://push.example.com/1',
        }),
      ];

      for (const req of checks) {
        const res = await req;
        expect(res.status).toBe(401);
        expect(res.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
      }
    });
  });

  describe('RLS isolation between user A and user B', () => {
    it('isolates list, unread count, markRead, and markAllRead per user', async () => {
      const a1 = await insertNotification({ userId: userA.id, title: 'A1' });
      const a2 = await insertNotification({ userId: userA.id, title: 'A2' });
      const b1 = await insertNotification({ userId: userB.id, title: 'B1' });
      await insertNotification({ userId: userB.id, title: 'B2' });

      // User A sees only A1, A2
      const listA = await agentA.get('/api/notifications');
      expect(listA.status).toBe(200);
      expect(listA.body.data.map((n: { id: string }) => n.id).sort()).toEqual([a1, a2].sort());

      const countA = await agentA.get('/api/notifications/unread-count');
      expect(countA.status).toBe(200);
      expect(countA.body.data.count).toBe(2);

      // User A cannot mark User B's notification as read -> 404 NOT_FOUND
      const crossRead = await agentA.post(`/api/notifications/${b1}/read`).send({});
      expect(crossRead.status).toBe(404);
      expect(crossRead.body.error.code).toBe(ErrorCode.NOT_FOUND);

      const b1Row = await q<{ read_at: Date | null }>(`select read_at from notifications where id = $1`, [
        b1,
      ]);
      expect(b1Row[0]!.read_at).toBeNull();

      // User A marks A1 read (idempotent timestamp)
      const tRead = new Date('2026-04-01T10:00:00.000Z');
      clock.set(tRead);
      const readA1 = await agentA.post(`/api/notifications/${a1}/read`).send({});
      expect(readA1.status).toBe(200);
      expect(readA1.body.data.readAt).toBe(tRead.toISOString());

      clock.set(new Date('2026-04-01T11:00:00.000Z'));
      const readA1Again = await agentA.post(`/api/notifications/${a1}/read`).send({});
      expect(readA1Again.status).toBe(200);
      expect(readA1Again.body.data.readAt).toBe(tRead.toISOString());

      expect((await agentA.get('/api/notifications/unread-count')).body.data.count).toBe(1);

      // markAllRead for User A marks only A2, leaving User B's 2 notifications unread
      const readAllA = await agentA.post('/api/notifications/read-all').send({});
      expect(readAllA.status).toBe(200);
      expect(readAllA.body.data.updated).toBe(1);
      expect((await agentA.get('/api/notifications/unread-count')).body.data.count).toBe(0);
      expect((await agentB.get('/api/notifications/unread-count')).body.data.count).toBe(2);

      // Direct RLS check with db.$tx
      const rlsRows = await ctx.prisma.$tx({ orgId: null, userId: userA.id, role: null }, (tx) =>
        tx.notification.findMany(),
      );
      expect(rlsRows.map((r) => r.id).sort()).toEqual([a1, a2].sort());
    });
  });

  describe('org-scoped notifications (regression: mark-read returned 500 on a row with an org_id)', () => {
    it('marks an org-tagged notification read, and read-all clears org-tagged rows from several orgs', async () => {
      const orgOne = await makeOrg();
      const orgTwo = await makeOrg();
      const n1 = await insertNotification({ userId: userA.id, orgId: orgOne.id, title: 'Org one' });
      const n2 = await insertNotification({ userId: userA.id, orgId: orgTwo.id, title: 'Org two' });
      const n3 = await insertNotification({ userId: userA.id, orgId: orgOne.id, title: 'Org one b' });

      const read = await agentA.post(`/api/notifications/${n1}/read`).send({});
      expect(read.status).toBe(200);
      expect(read.body.data.id).toBe(n1);
      expect(read.body.data.readAt).not.toBeNull();
      expect((await agentA.get('/api/notifications/unread-count')).body.data.count).toBe(2);

      const all = await agentA.post('/api/notifications/read-all').send({});
      expect(all.status).toBe(200);
      expect(all.body.data.updated).toBe(2);
      expect((await agentA.get('/api/notifications/unread-count')).body.data.count).toBe(0);
      const rows = await q<{ id: string; read_at: Date | null }>(
        `select id, read_at from notifications where id = any($1)`,
        [[n1, n2, n3]],
      );
      expect(rows.every((r) => r.read_at !== null)).toBe(true);
    });

    // V16: bm_app can no longer INSERT at all (grant), so the old RLS-specific message is now a permission error.
    it('refuses to insert a notification as bm_app, tagged with another org than the transaction context or not', async () => {
      const orgOne = await makeOrg();
      const orgTwo = await makeOrg();
      await expect(
        ctx.prisma.$tx({ orgId: orgOne.id, userId: userA.id, role: null }, (tx) =>
          tx.notification.create({
            data: { userId: userA.id, orgId: orgTwo.id, type: 'bill.issued', title: 'x' },
          }),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  describe('cursor pagination & N+1 query count', () => {
    it('paginates deterministically across ties in createdAt with no skips or duplicates', async () => {
      const sameTime = new Date('2026-04-02T10:00:00.000Z');
      const ids = [
        '10000000-0000-4000-8000-000000000001',
        '10000000-0000-4000-8000-000000000002',
        '10000000-0000-4000-8000-000000000003',
        '10000000-0000-4000-8000-000000000004',
        '10000000-0000-4000-8000-000000000005',
      ];
      for (const id of ids) {
        await insertNotification({ userId: userA.id, id, createdAt: sameTime, title: id });
      }
      const newestId = '20000000-0000-4000-8000-000000000006';
      const oldestId = '00000000-0000-4000-8000-000000000000';
      await insertNotification({
        userId: userA.id,
        id: newestId,
        createdAt: new Date('2026-04-03T10:00:00.000Z'),
      });
      await insertNotification({
        userId: userA.id,
        id: oldestId,
        createdAt: new Date('2026-04-01T10:00:00.000Z'),
      });

      const collected: string[] = [];
      let cursor: string | null = null;
      const cursorsSeen: Array<string | null> = [];

      do {
        const url = cursor ? `/api/notifications?limit=3&cursor=${cursor}` : `/api/notifications?limit=3`;
        const res = await agentA.get(url);
        expect(res.status).toBe(200);
        for (const item of res.body.data as Array<{ id: string }>) {
          collected.push(item.id);
        }
        cursor = res.body.page.nextCursor;
        cursorsSeen.push(cursor);
      } while (cursor !== null);

      expect(cursorsSeen).toEqual([ids[3], ids[0], null]);
      expect(collected).toEqual([newestId, ids[4], ids[3], ids[2], ids[1], ids[0], oldestId]);
    });

    it('uses a fixed SQL query count for 5 vs 50 rows (no N+1)', async () => {
      const counter = createQueryCounter();
      const countedDb: Db = createPrisma(appUrl(), { onQuery: counter.onQuery });
      const service = new NotificationsService(countedDb, 'test');

      try {
        for (let i = 0; i < 5; i++) {
          await insertNotification({
            userId: userA.id,
            createdAt: new Date(Date.now() - i * 1000),
          });
        }
        const five = await counter.measure(() => service.listNotifications(userA.id, { limit: 100 }));

        for (let i = 5; i < 50; i++) {
          await insertNotification({
            userId: userA.id,
            createdAt: new Date(Date.now() - i * 1000),
          });
        }
        const fifty = await counter.measure(() => service.listNotifications(userA.id, { limit: 100 }));

        expect(five.result.items).toHaveLength(5);
        expect(fifty.result.items).toHaveLength(50);
        expect(fifty.count).toBe(five.count);
      } finally {
        await countedDb.$disconnect();
      }
    });
  });

  describe('notification preferences', () => {
    it('returns shared defaults and persists non-locked updates while rejecting locked disables', async () => {
      const initial = await agentA.get('/api/notification-preferences');
      expect(initial.status).toBe(200);
      expect(initial.body.data).toHaveLength(NOTIFICATION_TYPES.length);

      const billDefault = DEFAULT_NOTIFICATION_PREFERENCES['bill.issued'];
      expect(initial.body.data.find((p: { type: string }) => p.type === 'bill.issued')).toEqual({
        type: 'bill.issued',
        inApp: billDefault.in_app,
        email: billDefault.email,
        push: billDefault.push,
        locked: false,
      });

      // Update non-locked preferences
      const updated = await agentA.put('/api/notification-preferences').send({
        preferences: [
          { type: 'bill.issued', channel: 'email', enabled: false },
          { type: 'maintenance.created', channel: 'email', enabled: true },
        ],
      });
      expect(updated.status).toBe(200);
      expect(updated.body.data.find((p: { type: string }) => p.type === 'bill.issued').email).toBe(false);
      expect(updated.body.data.find((p: { type: string }) => p.type === 'maintenance.created').email).toBe(
        true,
      );

      // Re-read confirms persistence
      const after = await agentA.get('/api/notification-preferences');
      expect(after.status).toBe(200);
      expect(after.body.data.find((p: { type: string }) => p.type === 'bill.issued').email).toBe(false);

      // Attempt to disable a locked notification type -> 400 VALIDATION_FAILED
      const lockedRes = await agentA.put('/api/notification-preferences').send({
        preferences: [{ type: 'user.security_alert', channel: 'email', enabled: false }],
      });
      expect(lockedRes.status).toBe(400);
      expect(lockedRes.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    });
  });

  describe('push subscriptions', () => {
    it('upserts by endpoint, validates protocol, and enforces ownership on delete', async () => {
      const endpoint = 'https://push.example.com/sub/123';

      const badProto = await agentA.post('/api/push/subscriptions').send({
        endpoint: 'ftp://push.example.com/sub/123',
        keys: { p256dh: 'p1', auth: 'a1' },
      });
      expect(badProto.status).toBe(400);
      expect(badProto.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);

      const created = await agentA.post('/api/push/subscriptions').send({
        endpoint,
        keys: { p256dh: 'p1', auth: 'a1' },
      });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({
        endpoint,
      });
      expect(created.body.data.id).toBeTruthy();

      // Re-registering same endpoint updates keys without duplicate row
      const updated = await agentA.post('/api/push/subscriptions').send({
        endpoint,
        keys: { p256dh: 'p2', auth: 'a2' },
      });
      expect(updated.status).toBe(201);
      expect(updated.body.data.id).toBe(created.body.data.id);

      const rows = await q<{ p256dh: string; user_id: string }>(
        `select p256dh, user_id from push_subscriptions where endpoint = $1`,
        [endpoint],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.p256dh).toBe('p2');
      expect(rows[0]!.user_id).toBe(userA.id);

      // User B cannot delete User A's subscription
      const crossDel = await agentB.delete('/api/push/subscriptions').send({ endpoint });
      expect(crossDel.status).toBe(200);
      expect(crossDel.body.data).toEqual({ deleted: false });

      const stillThere = await q(`select id from push_subscriptions where endpoint = $1`, [endpoint]);
      expect(stillThere).toHaveLength(1);

      // User A can delete their own subscription
      const ownDel = await agentA.delete('/api/push/subscriptions').send({ endpoint });
      expect(ownDel.status).toBe(200);
      expect(ownDel.body.data).toEqual({ deleted: true });

      const gone = await q(`select id from push_subscriptions where endpoint = $1`, [endpoint]);
      expect(gone).toHaveLength(0);
    });

    it('prevents cross-user subscription takeover on key mismatch (409) and allows matching-key reassign', async () => {
      const endpoint = 'https://fcm.googleapis.com/fcm/send/device-shared';

      const regA = await agentA.post('/api/push/subscriptions').send({
        endpoint,
        keys: { p256dh: 'owner-p256', auth: 'owner-auth' },
      });
      expect(regA.status).toBe(201);

      // User B with wrong keys gets 409 CONFLICT and ownership does not change
      const stealAttempt = await agentB.post('/api/push/subscriptions').send({
        endpoint,
        keys: { p256dh: 'attacker-p256', auth: 'attacker-auth' },
      });
      expect(stealAttempt.status).toBe(409);
      expect(stealAttempt.body.error.code).toBe(ErrorCode.CONFLICT);

      const ownerRows = await q<{ user_id: string }>(
        `select user_id from push_subscriptions where endpoint = $1`,
        [endpoint],
      );
      expect(ownerRows).toHaveLength(1);
      expect(ownerRows[0]!.user_id).toBe(userA.id);

      // Same browser / device re-signing in as User B presents the matching WebPush keys -> allowed
      const sharedDevice = await agentB.post('/api/push/subscriptions').send({
        endpoint,
        keys: { p256dh: 'owner-p256', auth: 'owner-auth' },
      });
      expect(sharedDevice.status).toBe(201);

      const movedRows = await q<{ user_id: string }>(
        `select user_id from push_subscriptions where endpoint = $1`,
        [endpoint],
      );
      expect(movedRows).toHaveLength(1);
      expect(movedRows[0]!.user_id).toBe(userB.id);
    });

    it('blocks internal SSRF endpoints in staging and prod while allowing known push hosts', async () => {
      const prodService = new NotificationsService(ctx.prisma, 'prod');
      const stagingService = new NotificationsService(ctx.prisma, 'staging');

      await expect(
        prodService.upsertPushSubscription(
          userA.id,
          { endpoint: 'https://127.0.0.1:6379/', keys: { p256dh: 'p1', auth: 'a1' } },
          null,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });

      await expect(
        stagingService.upsertPushSubscription(
          userA.id,
          { endpoint: 'https://fcm.googleapis.com:8443/fcm/send/x', keys: { p256dh: 'p1', auth: 'a1' } },
          null,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });

      await expect(
        prodService.upsertPushSubscription(
          userA.id,
          { endpoint: 'https://internal.example.com/push', keys: { p256dh: 'p1', auth: 'a1' } },
          null,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED, status: 400 });

      const accepted = await prodService.upsertPushSubscription(
        userA.id,
        { endpoint: 'https://fcm.googleapis.com/fcm/send/prod-ok', keys: { p256dh: 'p1', auth: 'a1' } },
        null,
      );
      expect(accepted.endpoint).toBe('https://fcm.googleapis.com/fcm/send/prod-ok');
    });
  });

  describe('transactional outbox rollback atomicity', () => {
    it('rolls back both notification and outbox rows when the transaction fails', async () => {
      const org = await makeOrg();
      const workerDb: Db = createPrisma(workerUrl()); // V16: only the worker creates notifications

      await expect(
        workerDb.$tx({ orgId: org.id, userId: org.landlordUserId, role: 'landlord' }, async (tx) => {
          await tx.notification.create({
            data: {
              orgId: org.id,
              userId: org.landlordUserId,
              type: 'bill.issued',
              title: 'Atomic test',
            },
          });
          await tx.outboxMessage.createMany({
            data: [
              {
                orgId: org.id,
                type: 'bill.issued',
                payload: { billId: MISSING_UUID },
              },
            ],
          });
          throw new Error('simulated failure after inserts');
        }),
      ).rejects.toThrow('simulated failure after inserts');

      const notifRows = await q(`select id from notifications where org_id = $1`, [org.id]);
      const outboxRows = await q(`select id from outbox where org_id = $1`, [org.id]);
      expect(notifRows).toHaveLength(0);
      expect(outboxRows).toHaveLength(0);
      await workerDb.$disconnect();
    });
  });
});
