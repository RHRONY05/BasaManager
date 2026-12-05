import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createPrisma, type Db } from '../../src/config/db';
import { deliverOutboxNow } from '../../src/config/mailer';
import { createLogger } from '../../src/lib/logger';
import { workerUrl } from '../helpers/env';
import { q } from '../helpers/pg';
import { makeOrg, makeBuilding, makeUnit, makeLease, makeBill, type Org } from '../helpers/factories';
import { buildTestApp, resetAll, latestMailTo, mailCount, type TestCtx } from '../helpers/auth';
import { actorIn, landlordOf, type Actor } from '../helpers/roles';
import { BACKOFF_MS, runDeliverOutbox } from '../../../worker/src/jobs/deliverOutbox';
import { runIssueReminders } from '../../../worker/src/jobs/issueReminders';
import { runApplyLateFees } from '../../../worker/src/jobs/applyLateFees';

describe('V11: outbox delivery, reminders, and late-fee org suspension', () => {
  let ctx: TestCtx;
  let workerPrisma: Db;
  const workerLogger = createLogger({ isTest: true });

  let org: Org;
  let building: string;
  let unit1: string;
  let lease1: string;
  let landlord: Actor;
  let assignedCaretaker: Actor;
  let unassignedCaretaker: Actor;
  let tenant: Actor;

  beforeAll(() => {
    ctx = buildTestApp();
    workerPrisma = createPrisma(workerUrl());
  });

  afterAll(async () => {
    await workerPrisma.$disconnect();
    await ctx.close();
  });

  beforeEach(async () => {
    await resetAll(ctx);
    org = await makeOrg();
    building = await makeBuilding(org.id, { dueDay: 10 });
    const otherBuilding = await makeBuilding(org.id, { name: 'Other Building' });
    unit1 = await makeUnit(org.id, building, { label: '1A' });
    lease1 = await makeLease(org.id, unit1, org.landlordUserId);
    landlord = await landlordOf(ctx, org);
    assignedCaretaker = await actorIn(ctx, org.id, 'caretaker', { buildingIds: [building] });
    unassignedCaretaker = await actorIn(ctx, org.id, 'caretaker', {
      buildingIds: [otherBuilding],
    });
    tenant = await actorIn(ctx, org.id, 'tenant');

    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, true)`,
      [org.id, lease1, tenant.membershipId],
    );
  });

  function workerCtx(now?: () => Date) {
    return {
      prisma: workerPrisma,
      redis: ctx.redis,
      logger: workerLogger,
      env: {
        APP_ENV: ctx.env.APP_ENV,
        APP_URL: ctx.env.APP_URL,
        SMTP_URL: ctx.env.SMTP_URL,
        MAIL_FROM: ctx.env.MAIL_FROM,
        VAPID_PUBLIC_KEY: ctx.env.VAPID_PUBLIC_KEY,
        VAPID_PRIVATE_KEY: ctx.env.VAPID_PRIVATE_KEY,
        VAPID_SUBJECT: ctx.env.VAPID_SUBJECT,
      },
      now,
    };
  }

  it('delivers bill.issued end-to-end: DB notification, Mailpit email, push call, and socket events', async () => {
    const billId = await makeBill(org.id, lease1, {
      periodMonth: '2026-12-01',
      totalPoisha: 1500000,
    });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    await q(
      `insert into push_subscriptions (user_id, endpoint, p256dh, auth)
       values ($1, 'https://push.example/tenant-1', 'key-p256', 'key-auth')`,
      [tenant.userId],
    );

    await q(
      `insert into outbox (org_id, type, payload)
       values ($1, 'bill.issued', $2::jsonb)`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id })],
    );

    const pushCalls: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];
    const emitted: Array<{ room: string; event: string; data: unknown }> = [];

    const stats = await runDeliverOutbox(workerCtx(), {
      pushSender: {
        sendNotification: async (sub, payload) => {
          pushCalls.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
          return { statusCode: 201 };
        },
      },
      emitter: {
        to: (room) => ({
          emit: (event, data) => {
            for (const r of [room].flat()) emitted.push({ room: r, event, data });
          },
        }),
      },
    });

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });

    // In-app notification row uses web money format (no .00 for whole taka)
    const notifs = await q<{ id: string; type: string; title: string; body: string; link: string }>(
      `select id, type, title, body, link from notifications where user_id = $1`,
      [tenant.userId],
    );
    expect(notifs).toHaveLength(1);
    expect(notifs[0]).toMatchObject({
      type: 'bill.issued',
      link: `/t/bills/${billId}`,
    });
    expect(notifs[0]!.body).toContain('৳15,000');
    expect(notifs[0]!.body).not.toContain('৳15,000.00');

    // Real Mailpit email via nodemailer
    const mail = await latestMailTo(tenant.email, { subject: /New bill issued/i });
    expect(mail.html).toContain('৳15,000.00');
    expect(mail.html).toContain('#0b5a61');
    expect(mail.text).toContain('1A');

    // Push call + lastSuccessAt updated
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]!.endpoint).toBe('https://push.example/tenant-1');
    expect(pushCalls[0]!.payload).toMatchObject({
      type: 'bill.issued',
      link: `/t/bills/${billId}`,
    });
    const subs = await q<{ last_success_at: Date | null }>(
      `select last_success_at from push_subscriptions where user_id = $1`,
      [tenant.userId],
    );
    expect(subs[0]!.last_success_at).not.toBeNull();

    // Socket events
    expect(emitted).toContainEqual({
      room: `user:${tenant.userId}`,
      event: 'notification:new',
      data: {
        id: notifs[0]!.id,
        type: 'bill.issued',
        title: notifs[0]!.title,
        link: `/t/bills/${billId}`,
      },
    });
    // #36: staff-scoped rooms only (landlords + the lease building's staff), never the whole-org room
    expect(emitted).toContainEqual({
      room: `org:${org.id}:landlord`,
      event: 'bill:updated',
      data: { billId, status: 'issued' },
    });
    expect(emitted.some((e) => e.room === `org:${org.id}`)).toBe(false);

    // Outbox marked done
    const outbox = await q<{ status: string; locked_at: Date | null }>(
      `select status, locked_at from outbox where org_id = $1`,
      [org.id],
    );
    expect(outbox[0]).toEqual({ status: 'done', locked_at: null });
  });

  it('respects disabled email and push preferences while still creating in-app notifications', async () => {
    const billId = await makeBill(org.id, lease1, { periodMonth: '2026-12-01' });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    await q(
      `insert into notification_preferences (user_id, type, channel, enabled)
       values ($1, 'bill.issued', 'email', false), ($1, 'bill.issued', 'push', false)`,
      [tenant.userId],
    );
    await q(
      `insert into push_subscriptions (user_id, endpoint, p256dh, auth)
       values ($1, 'https://push.example/pref-off', 'k', 'a')`,
      [tenant.userId],
    );
    await q(
      `insert into outbox (org_id, type, payload)
       values ($1, 'bill.issued', $2::jsonb)`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id })],
    );

    const pushSpy = vi.fn();
    const stats = await runDeliverOutbox(workerCtx(), {
      pushSender: { sendNotification: pushSpy },
      emitter: null,
    });

    expect(stats.delivered).toBe(1);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(await mailCount(tenant.email)).toBe(0);
    const notifs = await q(`select id from notifications where user_id = $1`, [tenant.userId]);
    expect(notifs).toHaveLength(1);
  });

  it('deletes expired push subscription on HTTP 410 without failing the outbox message', async () => {
    const billId = await makeBill(org.id, lease1, { periodMonth: '2026-12-01' });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    await q(
      `insert into push_subscriptions (user_id, endpoint, p256dh, auth)
       values ($1, 'https://push.example/gone-410', 'k', 'a')`,
      [tenant.userId],
    );
    await q(
      `insert into outbox (org_id, type, payload)
       values ($1, 'bill.issued', $2::jsonb)`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id })],
    );

    const stats = await runDeliverOutbox(workerCtx(), {
      pushSender: {
        sendNotification: async () => {
          throw Object.assign(new Error('Gone'), { statusCode: 410 });
        },
      },
      emitter: null,
    });

    expect(stats.delivered).toBe(1);
    const subs = await q(`select id from push_subscriptions where user_id = $1`, [tenant.userId]);
    expect(subs).toHaveLength(0);
    const outbox = await q<{ status: string }>(`select status from outbox where org_id = $1`, [org.id]);
    expect(outbox[0]!.status).toBe('done');
  });

  it('retries with exponential backoff and marks failed on the 5th attempt', async () => {
    const billId = await makeBill(org.id, lease1, { periodMonth: '2026-12-01' });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    const t0 = new Date('2026-12-05T10:00:00Z');
    const inserted = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload, next_attempt_at, created_at)
       values ($1, 'bill.issued', $2::jsonb, $3, $3) returning id`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id }), t0],
    );
    const outboxId = inserted[0]!.id;

    let current = new Date(t0.getTime());
    const failingSender = {
      sendMail: async () => {
        throw new Error('SMTP connection error ?token=secret_val_123');
      },
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const stats = await runDeliverOutbox(
        workerCtx(() => current),
        {
          emailSender: failingSender,
          pushSender: null,
          emitter: null,
        },
      );

      const [row] = await q<{
        status: string;
        attempts: number;
        next_attempt_at: Date;
        last_error: string;
        locked_at: Date | null;
      }>(`select status, attempts, next_attempt_at, last_error, locked_at from outbox where id = $1`, [
        outboxId,
      ]);

      expect(row!.attempts).toBe(attempt + 1);
      expect(row!.locked_at).toBeNull();
      expect(row!.last_error).not.toContain('secret_val_123');

      if (attempt < 4) {
        expect(stats.retried).toBe(1);
        expect(row!.status).toBe('pending');
        expect(row!.next_attempt_at.getTime()).toBe(current.getTime() + BACKOFF_MS[attempt]!);
        current = new Date(row!.next_attempt_at.getTime());
      } else {
        expect(stats.failed).toBe(1);
        expect(row!.status).toBe('failed');
      }
    }
  });

  it('recovers stale processing rows locked > 5 minutes ago', async () => {
    const billId = await makeBill(org.id, lease1, { periodMonth: '2026-12-01' });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    const now = new Date('2026-12-05T10:10:00Z');
    const staleLock = new Date(now.getTime() - 6 * 60_000);
    await q(
      `insert into outbox (org_id, type, payload, status, locked_at, next_attempt_at, created_at)
       values ($1, 'bill.issued', $2::jsonb, 'processing', $3, $3, $3)`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id }), staleLock],
    );

    const stats = await runDeliverOutbox(
      workerCtx(() => now),
      {
        pushSender: null,
        emitter: null,
      },
    );

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    const mail = await latestMailTo(tenant.email, { subject: /New bill issued/i });
    expect(mail.subject).toContain('New bill issued');
  });

  it('delivers pending auth emails normally without fixed-date cutover skipping', async () => {
    const oldTs = new Date('2026-12-03T23:59:59Z');
    const [row] = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload, created_at, next_attempt_at)
       values (null, 'user.verify_email', $1::jsonb, $2, $2) returning id`,
      [JSON.stringify({ email: tenant.email, token: 'verify-tok' }), oldTs],
    );

    const stats = await runDeliverOutbox(
      workerCtx(() => new Date('2026-12-05T10:00:00Z')),
      {
        pushSender: null,
        emitter: null,
      },
    );

    expect(stats.delivered).toBe(1);
    expect(await mailCount(tenant.email)).toBe(1);
    const [updated] = await q<{ status: string }>(`select status from outbox where id = $1`, [row!.id]);
    expect(updated!.status).toBe('done');
  });

  it('delivers payment.claim_submitted to landlord and assigned caretaker only', async () => {
    await q(
      `insert into outbox (org_id, type, payload)
       values ($1, 'payment.claim_submitted', $2::jsonb)`,
      [
        org.id,
        JSON.stringify({
          paymentId: '00000000-0000-4000-8000-000000000099',
          leaseId: lease1,
          amountPoisha: 500000,
          method: 'bkash',
          reference: 'TRX12345',
          paidOn: '2026-12-05',
          submittedBy: tenant.userId,
        }),
      ],
    );

    const stats = await runDeliverOutbox(workerCtx(), {
      pushSender: null,
      emitter: null,
    });

    expect(stats.delivered).toBe(1);
    expect(await mailCount(landlord.email)).toBe(1);
    expect(await mailCount(assignedCaretaker.email)).toBe(1);
    expect(await mailCount(unassignedCaretaker.email)).toBe(0);

    const ctNotifs = await q<{ link: string }>(`select link from notifications where user_id = $1`, [
      assignedCaretaker.userId,
    ]);
    expect(ctNotifs[0]!.link).toBe('/c/payments');
  });

  it('issueReminders queues and deduplicates all 4 offsets (-3, 0, +1, +7) and skips suspended orgs', async () => {
    // Active org with 4 bills matching offsets relative to Dhaka date 2026-12-10
    const u2 = await makeUnit(org.id, building, { label: '1B' });
    const u3 = await makeUnit(org.id, building, { label: '2A' });
    const u4 = await makeUnit(org.id, building, { label: '2B' });
    const l2 = await makeLease(org.id, u2, org.landlordUserId);
    const l3 = await makeLease(org.id, u3, org.landlordUserId);
    const l4 = await makeLease(org.id, u4, org.landlordUserId);

    const bBefore = await makeBill(org.id, lease1, { periodMonth: '2026-12-01' });
    const bDue = await makeBill(org.id, l2, { periodMonth: '2026-12-01' });
    const bOver1 = await makeBill(org.id, l3, { periodMonth: '2026-12-01' });
    const bOver7 = await makeBill(org.id, l4, { periodMonth: '2026-12-01' });

    await q(`update bills set status = 'issued', due_date = '2026-12-13' where id = $1`, [bBefore]);
    await q(
      `update bills set status = 'partially_paid', paid_poisha = 100, due_date = '2026-12-10' where id = $1`,
      [bDue],
    );
    await q(`update bills set status = 'issued', due_date = '2026-12-09' where id = $1`, [bOver1]);
    await q(`update bills set status = 'issued', due_date = '2026-12-03' where id = $1`, [bOver7]);

    // Suspended org bill that matches offset 0 and late fee eligibility
    const suspOrg = await makeOrg({ name: 'Suspended Org' });
    const suspBldg = await makeBuilding(suspOrg.id);
    await q(`update buildings set late_fee_type = 'flat', late_fee_value = 50000 where id = $1`, [suspBldg]);
    const suspUnit = await makeUnit(suspOrg.id, suspBldg, { label: 'S1' });
    const suspLease = await makeLease(suspOrg.id, suspUnit, suspOrg.landlordUserId);
    const suspBill = await makeBill(suspOrg.id, suspLease, { periodMonth: '2026-12-01' });
    await q(`update bills set status = 'issued', due_date = '2026-12-03' where id = $1`, [suspBill]);
    await q(`update organizations set status = 'suspended' where id = $1`, [suspOrg.id]);

    // 2026-12-10 09:00 Asia/Dhaka == 2026-12-10 03:00Z
    const now = () => new Date('2026-12-10T03:00:00.000Z');

    const first = await runIssueReminders(workerCtx(now));
    expect(first).toEqual({ evaluated: 4, queued: 4, skipped: 0 });

    const outboxRows = await q<{ org_id: string; payload: { billId: string; kind: string } }>(
      `select org_id, payload from outbox where type = 'bill.reminder' order by created_at`,
    );
    expect(outboxRows).toHaveLength(4);
    expect(outboxRows.every((r) => r.org_id === org.id)).toBe(true);
    expect(outboxRows.map((r) => r.payload.kind).sort()).toEqual(['before', 'due', 'overdue1', 'overdue7']);

    // Second run same day -> Redis dedup skips all 4
    const second = await runIssueReminders(workerCtx(now));
    expect(second).toEqual({ evaluated: 4, queued: 0, skipped: 4 });

    // Even if Redis is flushed, DB dedupeKey check skips all 4
    await ctx.redis.flushdb();
    const third = await runIssueReminders(workerCtx(now));
    expect(third).toEqual({ evaluated: 4, queued: 0, skipped: 4 });

    // applyLateFees skips suspended org
    const lateStats = await runApplyLateFees(workerCtx(now));
    expect(lateStats.applied).toBe(0);
    const suspOutbox = await q(`select id from outbox where org_id = $1`, [suspOrg.id]);
    expect(suspOutbox).toHaveLength(0);

    // deliverOutbox skips regular events for suspended org, but delivers org.suspended
    await q(
      `insert into outbox (org_id, type, payload) values
       ($1, 'bill.issued', $2::jsonb),
       ($1, 'org.suspended', $3::jsonb)`,
      [
        suspOrg.id,
        JSON.stringify({ billId: suspBill, leaseId: suspLease, orgId: suspOrg.id }),
        JSON.stringify({ orgId: suspOrg.id, reason: 'Unpaid platform fee' }),
      ],
    );
    const deliverStats = await runDeliverOutbox(workerCtx(now), {
      pushSender: null,
      emitter: null,
    });
    expect(deliverStats.skipped).toBe(1);
    expect(deliverStats.delivered).toBeGreaterThanOrEqual(1);
  });

  it('delivers in-app and 1 email per tenant when one tenant push endpoint throws 500 across 2 tenants', async () => {
    const tenant2 = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, false)`,
      [org.id, lease1, tenant2.membershipId],
    );

    const billId = await makeBill(org.id, lease1, {
      periodMonth: '2026-12-01',
      totalPoisha: 1800000,
    });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    await q(
      `insert into push_subscriptions (user_id, endpoint, p256dh, auth) values
       ($1, 'https://fcm.googleapis.com/fcm/send/t1-fail-500', 'k1', 'a1'),
       ($2, 'https://fcm.googleapis.com/fcm/send/t2-ok', 'k2', 'a2')`,
      [tenant.userId, tenant2.userId],
    );

    const [inserted] = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload) values ($1, 'bill.issued', $2::jsonb) returning id`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id })],
    );

    const stats = await runDeliverOutbox(workerCtx(), {
      pushSender: {
        sendNotification: async (sub) => {
          if (sub.endpoint.includes('t1-fail-500')) {
            throw Object.assign(new Error('Push Gateway 500'), { statusCode: 500 });
          }
          return { statusCode: 201 };
        },
      },
      emitter: null,
    });

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(await mailCount(tenant.email)).toBe(1);
    expect(await mailCount(tenant2.email)).toBe(1);

    const notifs = await q<{ user_id: string }>(
      `select user_id from notifications where user_id in ($1, $2)`,
      [tenant.userId, tenant2.userId],
    );
    expect(notifs).toHaveLength(2);

    const [outboxRow] = await q<{ status: string }>(`select status from outbox where id = $1`, [
      inserted!.id,
    ]);
    expect(outboxRow!.status).toBe('done');
  });

  it('resumes partial email failure per recipient on retry without duplicating sent emails or in-app rows', async () => {
    const tenant2 = await actorIn(ctx, org.id, 'tenant');
    await q(
      `insert into lease_tenants (org_id, lease_id, membership_id, is_primary) values ($1, $2, $3, false)`,
      [org.id, lease1, tenant2.membershipId],
    );

    const billId = await makeBill(org.id, lease1, {
      periodMonth: '2026-12-01',
      totalPoisha: 1200000,
    });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    const t0 = new Date('2026-12-05T10:00:00Z');
    const [inserted] = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload, next_attempt_at, created_at)
       values ($1, 'bill.issued', $2::jsonb, $3, $3) returning id`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id }), t0],
    );

    const sendCounts = new Map<string, number>();
    let failRecipient2 = true;
    const partialEmailSender = {
      sendMail: async (msg: { to: string }) => {
        if (failRecipient2 && msg.to === tenant2.email) {
          throw new Error('Transient SMTP failure for second tenant');
        }
        sendCounts.set(msg.to, (sendCounts.get(msg.to) ?? 0) + 1);
        return { messageId: `id-${msg.to}` };
      },
    };

    const tick1 = await runDeliverOutbox(
      workerCtx(() => t0),
      {
        emailSender: partialEmailSender,
        pushSender: null,
        emitter: null,
      },
    );
    expect(tick1).toEqual({ claimed: 1, delivered: 0, skipped: 0, retried: 1, failed: 0 });
    expect(sendCounts.get(tenant.email)).toBe(1);
    expect(sendCounts.get(tenant2.email) ?? 0).toBe(0);
    expect(
      await q(`select id from notifications where user_id in ($1, $2)`, [tenant.userId, tenant2.userId]),
    ).toHaveLength(2);

    const [midRow] = await q<{ status: string; next_attempt_at: Date }>(
      `select status, next_attempt_at from outbox where id = $1`,
      [inserted!.id],
    );
    expect(midRow!.status).toBe('pending');

    // Retry once SMTP recovers -> only tenant2 is mailed, tenant1 is skipped, still 2 in-app rows
    failRecipient2 = false;
    const tick2 = await runDeliverOutbox(
      workerCtx(() => new Date(midRow!.next_attempt_at.getTime())),
      {
        emailSender: partialEmailSender,
        pushSender: null,
        emitter: null,
      },
    );
    expect(tick2).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(sendCounts.get(tenant.email)).toBe(1);
    expect(sendCounts.get(tenant2.email)).toBe(1);
    expect(
      await q(`select id from notifications where user_id in ($1, $2)`, [tenant.userId, tenant2.userId]),
    ).toHaveLength(2);
    const [doneRow] = await q<{ status: string }>(`select status from outbox where id = $1`, [inserted!.id]);
    expect(doneRow!.status).toBe('done');
  });

  it('increments attempts during stale lock recovery, marks failed at 5 attempts, and enforces CAS on lock loss', async () => {
    const billId = await makeBill(org.id, lease1, { periodMonth: '2026-12-01' });
    await q(`update bills set status = 'issued', issued_at = now() where id = $1`, [billId]);

    const now = new Date('2026-12-05T10:10:00Z');
    const staleLock = new Date(now.getTime() - 6 * 60_000);

    // A row on its 4th attempt that went stale -> recovery increments to 5 -> marked failed, never re-claimed
    const [exhaustedRow] = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload, status, attempts, locked_at, next_attempt_at, created_at)
       values ($1, 'bill.issued', $2::jsonb, 'processing', 4, $3, $3, $3) returning id`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id }), staleLock],
    );

    const stats1 = await runDeliverOutbox(
      workerCtx(() => now),
      { pushSender: null, emitter: null },
    );
    expect(stats1.claimed).toBe(0);

    const [recoveredFailed] = await q<{ status: string; attempts: number; locked_at: Date | null }>(
      `select status, attempts, locked_at from outbox where id = $1`,
      [exhaustedRow!.id],
    );
    expect(recoveredFailed).toEqual({ status: 'failed', attempts: 5, locked_at: null });

    // CAS test: stale lock taken over mid-delivery prevents the old worker from overwriting the row
    const [casRow] = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload, status, attempts, next_attempt_at, created_at)
       values ($1, 'bill.issued', $2::jsonb, 'pending', 0, $3, $3) returning id`,
      [org.id, JSON.stringify({ billId, leaseId: lease1, orgId: org.id }), now],
    );

    let stoleLock = false;
    const stats2 = await runDeliverOutbox(
      workerCtx(() => now),
      {
        emailSender: {
          sendMail: async () => {
            if (!stoleLock) {
              stoleLock = true;
              await q(`update outbox set locked_at = $2 where id = $1`, [
                casRow!.id,
                new Date(now.getTime() + 60_000),
              ]);
            }
            return { messageId: 'm1' };
          },
        },
        pushSender: null,
        emitter: null,
      },
    );

    expect(stats2.delivered).toBe(0);
    const [stillProcessing] = await q<{ status: string; locked_at: Date | null }>(
      `select status, locked_at from outbox where id = $1`,
      [casRow!.id],
    );
    expect(stillProcessing!.status).toBe('processing');
    expect(stillProcessing!.locked_at!.getTime()).toBe(now.getTime() + 60_000);
  });

  it('refuses cross-org entity lookups and cross-org recipientUserIds in outbox payloads', async () => {
    const otherOrg = await makeOrg({ name: 'Other Org' });
    const otherBuilding = await makeBuilding(otherOrg.id);
    const otherUnit = await makeUnit(otherOrg.id, otherBuilding, { label: '9Z' });
    const otherLease = await makeLease(otherOrg.id, otherUnit, otherOrg.landlordUserId);
    const otherBill = await makeBill(otherOrg.id, otherLease, { periodMonth: '2026-12-01' });
    const otherTenant = await actorIn(ctx, otherOrg.id, 'tenant');

    await q(
      `insert into outbox (org_id, type, payload) values
       ($1, 'bill.issued', $2::jsonb),
       ($1, 'maintenance.created', $3::jsonb)`,
      [
        org.id,
        JSON.stringify({ billId: otherBill, leaseId: otherLease, orgId: org.id }),
        JSON.stringify({ recipientUserIds: [otherTenant.userId], title: 'Cross-org probe' }),
      ],
    );

    const stats = await runDeliverOutbox(workerCtx(), {
      pushSender: null,
      emitter: null,
    });

    expect(stats.skipped).toBe(1);
    expect(await mailCount(otherTenant.email)).toBe(0);
    expect(await q(`select id from notifications where user_id = $1`, [otherTenant.userId])).toHaveLength(0);
  });

  it('enforces unique dedupeKey via DB partial unique index on outbox', async () => {
    const dedupeKey = '00000000-0000-4000-8000-000000000123:due';
    await q(`insert into outbox (org_id, type, payload) values ($1, 'bill.reminder', $2::jsonb)`, [
      org.id,
      JSON.stringify({ dedupeKey }),
    ]);

    await expect(
      q(`insert into outbox (org_id, type, payload) values ($1, 'bill.reminder', $2::jsonb)`, [
        org.id,
        JSON.stringify({ dedupeKey }),
      ]),
    ).rejects.toThrow(/outbox_reminder_dedupe|duplicate key/i);
  });

  it('marks rows delivered synchronously by deliverOutboxNow as done so worker does not double-send in tests', async () => {
    const payload = { userId: tenant.userId, email: tenant.email, token: 'sync-tok-123' };
    const [row] = await q<{ id: string }>(
      `insert into outbox (org_id, type, payload) values (null, 'user.verify_email', $1::jsonb) returning id`,
      [JSON.stringify(payload)],
    );

    await deliverOutboxNow([{ type: 'user.verify_email', payload }]);

    const [updated] = await q<{ status: string }>(`select status from outbox where id = $1`, [row!.id]);
    expect(updated!.status).toBe('done');

    const stats = await runDeliverOutbox(workerCtx(), { pushSender: null, emitter: null });
    expect(stats.claimed).toBe(0);
    expect(await mailCount(tenant.email)).toBe(1);
  });
});
