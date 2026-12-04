import { describe, it, expect, vi } from 'vitest';
import cron from 'node-cron';
import {
  BACKOFF_MS,
  PRE_V11_CUTOVER,
  deliverOutboxJob,
  runDeliverOutbox,
  sanitizeOutboxError,
  type ClaimedOutboxRow,
} from './deliverOutbox.js';
import type { JobContext } from './index.js';

function makeOutboxRow(overrides: Partial<ClaimedOutboxRow> = {}): ClaimedOutboxRow {
  return {
    id: 'outbox-1',
    orgId: 'org-1',
    type: 'bill.issued',
    payload: { billId: 'bill-1', leaseId: 'lease-1', orgId: 'org-1' },
    status: 'processing',
    attempts: 0,
    nextAttemptAt: new Date('2026-12-05T10:00:00Z'),
    lastError: null,
    lockedAt: new Date('2026-12-05T10:00:00Z'),
    createdAt: new Date('2026-12-05T09:59:00Z'),
    ...overrides,
  };
}

function makeMockContext(claimedRows: ClaimedOutboxRow[], overrides: Record<string, unknown> = {}) {
  const outboxUpdates: Array<Record<string, unknown>> = [];
  const notificationsCreated: Array<Record<string, unknown>> = [];
  const pushDeleted: Array<Record<string, unknown>> = [];
  const pushUpdated: Array<Record<string, unknown>> = [];

  const mockTx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue(claimedRows),
    organization: {
      findUnique: vi.fn().mockResolvedValue({ status: 'active', name: 'Rahman Properties' }),
    },
    bill: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'bill-1',
        orgId: 'org-1',
        leaseId: 'lease-1',
        status: 'issued',
        periodMonth: new Date('2026-12-01T00:00:00Z'),
        dueDate: new Date('2026-12-10T00:00:00Z'),
        totalPoisha: BigInt(1500000),
        paidPoisha: BigInt(0),
      }),
    },
    lease: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'lease-1',
        org: { name: 'Rahman Properties' },
        unit: {
          label: '1A',
          buildingId: 'bldg-1',
          building: { id: 'bldg-1', name: 'Rahman Villa' },
        },
        tenants: [
          {
            isPrimary: true,
            membership: {
              status: 'active',
              user: {
                id: 'user-tenant-1',
                email: 'tenant1@example.com',
                fullName: 'Karim Ahmed',
                deletedAt: null,
              },
            },
          },
        ],
      }),
    },
    membership: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    user: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    notificationPreference: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    pushSubscription: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'sub-1',
          userId: 'user-tenant-1',
          endpoint: 'https://push.example/sub-1',
          p256dh: 'p256dh-key',
          auth: 'auth-key',
        },
      ]),
      update: vi.fn().mockImplementation((args) => {
        pushUpdated.push(args);
        return Promise.resolve({});
      }),
      deleteMany: vi.fn().mockImplementation((args) => {
        pushDeleted.push(args);
        return Promise.resolve({ count: 1 });
      }),
    },
    notification: {
      create: vi.fn().mockImplementation(({ data }) => {
        const created = { id: 'notif-1', ...data };
        notificationsCreated.push(created);
        return Promise.resolve(created);
      }),
    },
    outboxMessage: {
      update: vi.fn().mockImplementation((args) => {
        outboxUpdates.push(args);
        return Promise.resolve({});
      }),
    },
    ...overrides,
  };

  const ctx = {
    prisma: {
      $tx: vi.fn().mockImplementation((_auth, fn) => fn(mockTx)),
    },
    redis: {} as never,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as never,
    env: {
      APP_ENV: 'test',
      APP_URL: 'https://basamanager.test',
      MAIL_FROM: 'BasaManager <no-reply@basamanager.test>',
    },
  } as unknown as JobContext;

  return { ctx, mockTx, outboxUpdates, notificationsCreated, pushDeleted, pushUpdated };
}

describe('deliverOutbox', () => {
  it('validates 6-field cron schedule */15 * * * * * with node-cron 4.6', () => {
    expect(deliverOutboxJob.name).toBe('deliverOutbox');
    expect(deliverOutboxJob.schedule).toBe('*/15 * * * * *');
    expect(deliverOutboxJob.ttlMs).toBe(30_000);
    expect(cron.validate(deliverOutboxJob.schedule)).toBe(true);
  });

  it('delivers in-app, email, push, and socket events for bill.issued', async () => {
    const row = makeOutboxRow();
    const { ctx, outboxUpdates, notificationsCreated, pushUpdated } = makeMockContext([row]);

    const sendMail = vi.fn().mockResolvedValue({ messageId: 'm1' });
    const sendNotification = vi.fn().mockResolvedValue({ statusCode: 201 });
    const emitted: Array<{ room: string; event: string; data: unknown }> = [];
    const emitter = {
      to: (room: string) => ({
        emit: (event: string, data: unknown) => {
          emitted.push({ room, event, data });
        },
      }),
    };

    const now = new Date('2026-12-05T10:00:00Z');
    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: { sendNotification },
      emitter,
      now: () => now,
    });

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail.mock.calls[0]![0]).toMatchObject({
      to: 'tenant1@example.com',
      from: 'BasaManager <no-reply@basamanager.test>',
    });
    expect(sendNotification).toHaveBeenCalledOnce();
    expect(pushUpdated).toHaveLength(1);
    expect(notificationsCreated).toHaveLength(1);
    expect(notificationsCreated[0]).toMatchObject({
      userId: 'user-tenant-1',
      type: 'bill.issued',
      link: '/t/bills/bill-1',
    });
    expect(emitted).toContainEqual({
      room: 'user:user-tenant-1',
      event: 'notification:new',
      data: {
        id: 'notif-1',
        type: 'bill.issued',
        title: 'New bill issued (2026-12)',
        link: '/t/bills/bill-1',
      },
    });
    expect(emitted).toContainEqual({
      room: 'org:org-1',
      event: 'bill:updated',
      data: { billId: 'bill-1', status: 'issued' },
    });
    expect(outboxUpdates[0]).toMatchObject({
      where: { id: 'outbox-1' },
      data: { status: 'done', lockedAt: null, lastError: null },
    });
  });

  it('respects user notification preferences for non-locked types', async () => {
    const row = makeOutboxRow();
    const { ctx, notificationsCreated } = makeMockContext([row], {
      notificationPreference: {
        findMany: vi.fn().mockResolvedValue([
          { type: 'bill.issued', channel: 'email', enabled: false },
          { type: 'bill.issued', channel: 'push', enabled: false },
          { type: 'bill.issued', channel: 'in_app', enabled: true },
        ]),
      },
    });

    const sendMail = vi.fn();
    const sendNotification = vi.fn();

    await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: { sendNotification },
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(sendMail).not.toHaveBeenCalled();
    expect(sendNotification).not.toHaveBeenCalled();
    expect(notificationsCreated).toHaveLength(1);
  });

  it('deletes expired push subscription on 404 or 410 without failing delivery', async () => {
    const row = makeOutboxRow();
    const { ctx, pushDeleted, outboxUpdates } = makeMockContext([row]);

    const goneErr = Object.assign(new Error('Gone'), { statusCode: 410 });
    const sendNotification = vi.fn().mockRejectedValue(goneErr);
    const sendMail = vi.fn().mockResolvedValue({});

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: { sendNotification },
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats.delivered).toBe(1);
    expect(pushDeleted).toEqual([{ where: { id: 'sub-1' } }]);
    expect(outboxUpdates[0]).toMatchObject({
      where: { id: 'outbox-1' },
      data: { status: 'done' },
    });
  });

  it('skips pre-V11 auth rows created before 2026-12-04T00:00:00Z and marks done', async () => {
    const preRow = makeOutboxRow({
      id: 'outbox-pre',
      orgId: null,
      type: 'user.verify_email',
      payload: { email: 'old@example.com', token: 'secret-tok' },
      createdAt: new Date(PRE_V11_CUTOVER.getTime() - 1000),
    });
    const { ctx, outboxUpdates } = makeMockContext([preRow]);
    const sendMail = vi.fn();

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats.skipped).toBe(1);
    expect(sendMail).not.toHaveBeenCalled();
    expect(outboxUpdates[0]).toMatchObject({
      where: { id: 'outbox-pre' },
      data: { status: 'done', lockedAt: null },
    });
  });

  it('skips suspended org events except org.suspended', async () => {
    const suspendedBill = makeOutboxRow({ id: 'outbox-susp-bill', type: 'bill.issued' });
    const orgSuspended = makeOutboxRow({
      id: 'outbox-org-susp',
      type: 'org.suspended',
      payload: { orgId: 'org-1', reason: 'Abuse', email: 'landlord@example.com' },
    });

    const { ctx, outboxUpdates } = makeMockContext([suspendedBill, orgSuspended], {
      organization: {
        findUnique: vi.fn().mockResolvedValue({ status: 'suspended', name: 'Suspended Org' }),
      },
    });
    const sendMail = vi.fn().mockResolvedValue({});

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats.skipped).toBe(1);
    expect(stats.delivered).toBe(1);
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail.mock.calls[0]![0].to).toBe('landlord@example.com');
    expect(outboxUpdates).toHaveLength(2);
  });

  it('applies exponential backoff on failures and marks failed on 5th attempt', async () => {
    const now = new Date('2026-12-05T10:00:00Z');
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = makeOutboxRow({ id: `outbox-err-${attempt}`, attempts: attempt });
      const { ctx, outboxUpdates } = makeMockContext([row]);
      const sendMail = vi
        .fn()
        .mockRejectedValue(new Error('SMTP down smtps://resend:re_secret@smtp.resend.com'));

      const stats = await runDeliverOutbox(ctx, {
        emailSender: { sendMail },
        pushSender: null,
        emitter: null,
        now: () => now,
      });

      const updateData = outboxUpdates[0]!.data as Record<string, unknown>;
      expect(updateData.attempts).toBe(attempt + 1);
      expect(String(updateData.lastError)).not.toContain('re_secret');
      expect(String(updateData.lastError)).toContain('[REDACTED]@');

      if (attempt < 4) {
        expect(stats.retried).toBe(1);
        expect(updateData.status).toBe('pending');
        expect(updateData.nextAttemptAt).toEqual(new Date(now.getTime() + BACKOFF_MS[attempt]!));
      } else {
        expect(stats.failed).toBe(1);
        expect(updateData.status).toBe('failed');
      }
    }
  });

  it('truncates error messages to 500 chars and strips secrets', () => {
    const huge = `Error token=abc123 Bearer my.jwt.token ${'x'.repeat(600)}`;
    const sanitized = sanitizeOutboxError(new Error(huge));
    expect(sanitized.length).toBe(500);
    expect(sanitized).not.toContain('abc123');
    expect(sanitized).not.toContain('my.jwt.token');
  });

  it('resolves landlord and assigned caretaker for payment.claim_submitted', async () => {
    const row = makeOutboxRow({
      id: 'outbox-claim',
      type: 'payment.claim_submitted',
      payload: {
        paymentId: 'pay-1',
        leaseId: 'lease-1',
        amountPoisha: 500000,
        method: 'bkash',
        reference: 'TRX999',
        paidOn: '2026-12-05',
        submittedBy: 'user-tenant-1',
      },
    });

    const { ctx, notificationsCreated } = makeMockContext([row], {
      membership: {
        findMany: vi.fn().mockResolvedValue([
          {
            role: 'landlord',
            user: {
              id: 'user-ll',
              email: 'll@example.com',
              fullName: 'Rahim Landlord',
              deletedAt: null,
            },
          },
          {
            role: 'caretaker',
            user: {
              id: 'user-ct',
              email: 'ct@example.com',
              fullName: 'Kamal Caretaker',
              deletedAt: null,
            },
          },
        ]),
      },
    });

    const sendMail = vi.fn().mockResolvedValue({});
    await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(notificationsCreated).toHaveLength(2);
    expect(notificationsCreated.find((n) => n.userId === 'user-ll')?.link).toBe('/l/payments');
    expect(notificationsCreated.find((n) => n.userId === 'user-ct')?.link).toBe('/c/payments');
  });
});
