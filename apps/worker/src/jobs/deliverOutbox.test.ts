import { describe, it, expect, vi } from 'vitest';
import cron from 'node-cron';
import {
  BACKOFF_MS,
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
  let notifSeq = 0;

  const orgResult = { status: 'active', name: 'Rahman Properties' };
  const billResult = {
    id: 'bill-1',
    orgId: 'org-1',
    leaseId: 'lease-1',
    status: 'issued',
    periodMonth: new Date('2026-12-01T00:00:00Z'),
    dueDate: new Date('2026-12-10T00:00:00Z'),
    totalPoisha: BigInt(1500000),
    paidPoisha: BigInt(0),
  };
  const leaseResult = {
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
  };

  const mockTx = {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue(claimedRows),
    organization: {
      findFirst: vi.fn().mockResolvedValue(orgResult),
      findUnique: vi.fn().mockResolvedValue(orgResult),
    },
    bill: {
      findFirst: vi.fn().mockResolvedValue(billResult),
      findUnique: vi.fn().mockResolvedValue(billResult),
    },
    lease: {
      findFirst: vi.fn().mockResolvedValue(leaseResult),
      findUnique: vi.fn().mockResolvedValue(leaseResult),
    },
    payment: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    maintenanceRequest: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    notice: {
      findFirst: vi.fn().mockResolvedValue(null),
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
          endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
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
        notifSeq += 1;
        const created = { id: `notif-${notifSeq}`, ...data };
        notificationsCreated.push(created);
        return Promise.resolve(created);
      }),
    },
    outboxMessage: {
      updateMany: vi.fn().mockImplementation((args) => {
        outboxUpdates.push(args);
        return Promise.resolve({ count: 1 });
      }),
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
    const emitted: Array<{ room: string; rooms: string[]; event: string; data: unknown }> = [];
    const emitter = {
      to: (target: string | string[]) => ({
        emit: (event: string, data: unknown) => {
          const rooms = [target].flat();
          emitted.push({ room: rooms.join(','), rooms, event, data });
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
      body: 'Bill for 1A: ৳15,000. Due 2026-12-10.',
      link: '/t/bills/bill-1',
    });
    expect(emitted).toContainEqual({
      room: 'user:user-tenant-1',
      rooms: ['user:user-tenant-1'],
      event: 'notification:new',
      data: {
        id: 'notif-1',
        type: 'bill.issued',
        title: 'New bill issued (2026-12)',
        link: '/t/bills/bill-1',
      },
    });
    // #36: bill events reach the org's landlords and the lease building's staff, never the whole-org room
    expect(
      emitted
        .filter((e) => e.event === 'bill:updated')
        .flatMap((e) => e.rooms)
        .sort(),
    ).toEqual(['building:bldg-1:staff', 'org:org-1:landlord', 'user:user-tenant-1']);
    expect(emitted.some((e) => e.rooms.includes('org:org-1'))).toBe(false);
    // #46: one emit for the whole broadcast, so no socket hears bill:updated twice
    expect(emitted.filter((e) => e.event === 'bill:updated')).toHaveLength(1);
    const doneUpdate = outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done');
    expect(doneUpdate).toMatchObject({
      where: { id: 'outbox-1', status: 'processing', lockedAt: row.lockedAt },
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
    const doneUpdate = outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done');
    expect(doneUpdate).toMatchObject({
      where: { id: 'outbox-1', status: 'processing', lockedAt: row.lockedAt },
      data: { status: 'done' },
    });
  });

  it('skips suspended org events except org.suspended', async () => {
    const suspendedBill = makeOutboxRow({ id: 'outbox-susp-bill', type: 'bill.issued' });
    const orgSuspended = makeOutboxRow({
      id: 'outbox-org-susp',
      type: 'org.suspended',
      payload: { orgId: 'org-1', reason: 'Abuse', email: 'landlord@example.com' },
    });

    const suspOrg = { status: 'suspended', name: 'Suspended Org' };
    const { ctx, outboxUpdates } = makeMockContext([suspendedBill, orgSuspended], {
      organization: {
        findFirst: vi.fn().mockResolvedValue(suspOrg),
        findUnique: vi.fn().mockResolvedValue(suspOrg),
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
    const terminalUpdates = outboxUpdates.filter((u) => 'status' in (u.data as Record<string, unknown>));
    expect(terminalUpdates).toHaveLength(2);
  });

  it('delivers an org-less org.suspended row (admin context) by resolving the org and recipients from the payload', async () => {
    const row = makeOutboxRow({
      id: 'outbox-admin-susp',
      orgId: null,
      type: 'org.suspended',
      payload: {
        orgId: 'org-1',
        reason: 'Unpaid subscription',
        orgName: 'Gamma Estates',
        recipientUserIds: ['user-landlord-1'],
      },
    });
    const userFindMany = vi
      .fn()
      .mockResolvedValue([{ id: 'user-landlord-1', email: 'landlord@example.com', fullName: 'Land Lord' }]);
    const suspOrg = { status: 'suspended', name: 'Gamma Estates' };
    const { ctx } = makeMockContext([row], {
      organization: {
        findFirst: vi.fn().mockResolvedValue(suspOrg),
        findUnique: vi.fn().mockResolvedValue(suspOrg),
      },
      user: { findMany: userFindMany },
    });
    const sendMail = vi.fn().mockResolvedValue({});

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats.delivered).toBe(1);
    expect(userFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ memberships: { some: { orgId: 'org-1', status: 'active' } } }),
      }),
    );
    expect(sendMail.mock.calls[0]![0].to).toBe('landlord@example.com');
    expect(sendMail.mock.calls[0]![0].subject).toContain('Gamma Estates');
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

      const statusUpdate = outboxUpdates.find((u) => 'status' in (u.data as Record<string, unknown>))!;
      const updateData = statusUpdate.data as Record<string, unknown>;
      expect(statusUpdate.where).toEqual({
        id: `outbox-err-${attempt}`,
        status: 'processing',
        lockedAt: row.lockedAt,
      });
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

  it('#53: payment.flagged (online payment after move-out) goes to the landlord only, linking to the lease', async () => {
    const row = makeOutboxRow({
      id: 'outbox-flagged',
      type: 'payment.flagged',
      payload: {
        reason: 'after_move_out',
        leaseId: 'lease-1',
        tranId: 'BM-1-ABCD',
        amountPoisha: 500000,
        title: 'Online payment received after move-out',
        body: 'An online payment of ৳5,000 (BM-1-ABCD) arrived after this lease ended. It was not recorded: refund it in SSLCommerz.',
        link: '/l/leases/lease-1',
      },
    });
    const { ctx, notificationsCreated, outboxUpdates } = makeMockContext([row], {
      membership: {
        findMany: vi.fn().mockResolvedValue([
          {
            role: 'landlord',
            user: { id: 'user-ll', email: 'll@example.com', fullName: 'Rahim Landlord', deletedAt: null },
          },
          {
            role: 'caretaker',
            user: { id: 'user-ct', email: 'ct@example.com', fullName: 'Kamal Caretaker', deletedAt: null },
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

    expect(notificationsCreated).toHaveLength(1);
    expect(notificationsCreated[0]).toMatchObject({
      userId: 'user-ll',
      type: 'payment.flagged',
      title: 'Online payment received after move-out',
      link: '/l/leases/lease-1',
    });
    expect(String(notificationsCreated[0]!.body)).toMatch(/refund it in SSLCommerz/);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = sendMail.mock.calls[0]![0] as { to: string; subject: string; html: string };
    expect(mail.to).toBe('ll@example.com');
    expect(mail.subject).toMatch(/Online payment received after move-out/);
    expect(mail.html).toContain('https://basamanager.test/l/leases/lease-1');
    expect(outboxUpdates.some((u) => (u.data as { status?: string }).status === 'done')).toBe(true);
  });

  it('handles 2 tenants when push returns 500 for tenant A: each gets 1 email and 1 in-app row, row ends done', async () => {
    const row = makeOutboxRow({ id: 'outbox-two-tenants' });
    const twoTenantLease = {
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
            user: { id: 'user-a', email: 'tenant-a@example.com', fullName: 'Tenant A', deletedAt: null },
          },
        },
        {
          isPrimary: false,
          membership: {
            status: 'active',
            user: { id: 'user-b', email: 'tenant-b@example.com', fullName: 'Tenant B', deletedAt: null },
          },
        },
      ],
    };

    const { ctx, mockTx, notificationsCreated, outboxUpdates } = makeMockContext([row], {
      lease: {
        findFirst: vi.fn().mockResolvedValue(twoTenantLease),
      },
      pushSubscription: {
        findMany: vi.fn().mockImplementation(({ where }) => {
          if (where.userId === 'user-a') {
            return Promise.resolve([
              {
                id: 'sub-a',
                userId: 'user-a',
                endpoint: 'https://fcm.googleapis.com/fcm/send/secret-a',
                p256dh: 'p256dh-secret-a',
                auth: 'auth-secret-a',
              },
            ]);
          }
          return Promise.resolve([
            {
              id: 'sub-b',
              userId: 'user-b',
              endpoint: 'https://fcm.googleapis.com/fcm/send/secret-b',
              p256dh: 'p256dh-secret-b',
              auth: 'auth-secret-b',
            },
          ]);
        }),
        update: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    });

    const sentEmailsTo: string[] = [];
    const sendMail = vi.fn().mockImplementation(async (msg: { to: string }) => {
      sentEmailsTo.push(msg.to);
      return { messageId: `m-${msg.to}` };
    });
    const sendNotification = vi.fn().mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.includes('secret-a')) {
        throw Object.assign(new Error('Internal Server Error'), {
          statusCode: 500,
          endpoint: sub.endpoint,
        });
      }
      return { statusCode: 201 };
    });

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: { sendNotification },
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(sentEmailsTo).toEqual(['tenant-a@example.com', 'tenant-b@example.com']);
    expect(notificationsCreated).toHaveLength(2);
    expect(mockTx.pushSubscription.deleteMany).not.toHaveBeenCalled();

    const warnCalls = (ctx.logger.warn as ReturnType<typeof vi.fn>).mock.calls;
    const serializedWarns = JSON.stringify(warnCalls);
    expect(serializedWarns).not.toContain('secret-a');
    expect(serializedWarns).not.toContain('p256dh-secret-a');
    expect(serializedWarns).not.toContain('auth-secret-a');

    const doneUpdate = outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done');
    expect(doneUpdate).toBeDefined();
  });

  it('resumes partial email SMTP failure on retry without re-sending already delivered recipient email or in-app', async () => {
    let persistedPayload: Record<string, unknown> = {
      billId: 'bill-1',
      leaseId: 'lease-1',
      orgId: 'org-1',
    };

    const twoTenantLease = {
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
            user: { id: 'user-a', email: 'tenant-a@example.com', fullName: 'Tenant A', deletedAt: null },
          },
        },
        {
          isPrimary: false,
          membership: {
            status: 'active',
            user: { id: 'user-b', email: 'tenant-b@example.com', fullName: 'Tenant B', deletedAt: null },
          },
        },
      ],
    };

    const makeRowWithState = (attempts: number) =>
      makeOutboxRow({
        id: 'outbox-partial',
        attempts,
        payload: persistedPayload,
      });

    let failTenantB = true;
    const sentEmailsTo: string[] = [];
    const sendMail = vi.fn().mockImplementation(async (msg: { to: string }) => {
      if (failTenantB && msg.to === 'tenant-b@example.com') {
        throw new Error('421 Temporary SMTP failure');
      }
      sentEmailsTo.push(msg.to);
      return { messageId: `m-${msg.to}` };
    });

    const notificationsAll: Array<Record<string, unknown>> = [];
    const emitted: Array<{ room: string; rooms: string[]; event: string; data: unknown }> = [];
    const emitter = {
      to: (target: string | string[]) => ({
        emit: (event: string, data: unknown) => {
          const rooms = [target].flat();
          emitted.push({ room: rooms.join(','), rooms, event, data });
        },
      }),
    };

    const updateManySpy = vi.fn().mockImplementation(({ data }) => {
      if (data.payload) {
        persistedPayload = data.payload as Record<string, unknown>;
      }
      return Promise.resolve({ count: 1 });
    });

    const { ctx: ctx1 } = makeMockContext([makeRowWithState(0)], {
      lease: { findFirst: vi.fn().mockResolvedValue(twoTenantLease) },
      pushSubscription: { findMany: vi.fn().mockResolvedValue([]) },
      outboxMessage: { updateMany: updateManySpy },
      notification: {
        create: vi.fn().mockImplementation(({ data }) => {
          const rec = { id: `n-${notificationsAll.length + 1}`, ...data };
          notificationsAll.push(rec);
          return Promise.resolve(rec);
        }),
      },
    });

    const stats1 = await runDeliverOutbox(ctx1, {
      emailSender: { sendMail },
      pushSender: null,
      emitter,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats1).toEqual({ claimed: 1, delivered: 0, skipped: 0, retried: 1, failed: 0 });
    expect(sentEmailsTo).toEqual(['tenant-a@example.com']);
    expect(notificationsAll).toHaveLength(2);
    expect(
      emitted
        .filter((e) => e.event === 'bill:updated')
        .flatMap((e) => e.rooms)
        .sort(),
    ).toEqual(['building:bldg-1:staff', 'org:org-1:landlord', 'user:user-a', 'user:user-b']);

    // Tick 2: Tenant B's SMTP recovers -> only Tenant B gets email, in-app/socket NOT repeated
    failTenantB = false;
    const { ctx: ctx2 } = makeMockContext([makeRowWithState(1)], {
      lease: { findFirst: vi.fn().mockResolvedValue(twoTenantLease) },
      pushSubscription: { findMany: vi.fn().mockResolvedValue([]) },
      outboxMessage: { updateMany: updateManySpy },
      notification: {
        create: vi.fn().mockImplementation(({ data }) => {
          const rec = { id: `n-${notificationsAll.length + 1}`, ...data };
          notificationsAll.push(rec);
          return Promise.resolve(rec);
        }),
      },
    });

    const stats2 = await runDeliverOutbox(ctx2, {
      emailSender: { sendMail },
      pushSender: null,
      emitter,
      now: () => new Date('2026-12-05T10:02:00Z'),
    });

    expect(stats2).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(sentEmailsTo).toEqual(['tenant-a@example.com', 'tenant-b@example.com']);
    expect(notificationsAll).toHaveLength(2);
    expect(emitted.filter((e) => e.event === 'bill:updated')).toHaveLength(1);
  });

  it('aborts cleanly without creating notifications or counting delivery when CAS lock is lost', async () => {
    const row = makeOutboxRow({ id: 'outbox-cas-lost' });
    const { ctx, mockTx, notificationsCreated } = makeMockContext([row], {
      outboxMessage: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    });
    const sendMail = vi.fn();

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats).toEqual({ claimed: 1, delivered: 0, skipped: 0, retried: 0, failed: 0 });
    expect(mockTx.notification.create).not.toHaveBeenCalled();
    expect(notificationsCreated).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
    expect(ctx.logger.warn).toHaveBeenCalled();
  });

  it('increments attempts during stale lock recovery SQL and skips cross-org entities cleanly', async () => {
    const crossOrgRow = makeOutboxRow({ id: 'outbox-cross-org', orgId: 'org-1', type: 'bill.issued' });
    const { ctx, mockTx, notificationsCreated, outboxUpdates } = makeMockContext([crossOrgRow], {
      bill: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    });
    const sendMail = vi.fn();

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats).toEqual({ claimed: 1, delivered: 0, skipped: 1, retried: 0, failed: 0 });
    expect(sendMail).not.toHaveBeenCalled();
    expect(notificationsCreated).toHaveLength(0);
    expect(mockTx.bill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'bill-1', orgId: 'org-1' } }),
    );
    const doneUpdate = outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done');
    expect(doneUpdate).toBeDefined();

    const staleSqlStrings = mockTx.$executeRaw.mock.calls[0]![0] as TemplateStringsArray;
    expect(staleSqlStrings.join('?')).toContain('SET attempts = attempts + 1');
  });

  it('scopes explicit recipientUserIds by orgId active membership and uses payload.reason for security_alert', async () => {
    const maintRow = makeOutboxRow({
      id: 'outbox-maint',
      orgId: 'org-1',
      type: 'maintenance.updated',
      payload: {
        requestId: 'req-1',
        recipientUserIds: ['user-org-1', 'user-org-2'],
        status: 'resolved',
      },
    });
    const alertWithReason = makeOutboxRow({
      id: 'outbox-alert-reason',
      orgId: null,
      type: 'user.security_alert',
      payload: { userId: 'user-sec-1', email: 'sec@example.com', reason: 'Password changed from new IP.' },
    });
    const alertFallback = makeOutboxRow({
      id: 'outbox-alert-fallback',
      orgId: null,
      type: 'user.security_alert',
      payload: { userId: 'user-sec-2', email: 'sec2@example.com' },
    });

    const userFindMany = vi
      .fn()
      .mockResolvedValueOnce([{ id: 'user-org-1', email: 'u1@example.com', fullName: 'Org1 User' }])
      .mockResolvedValueOnce([{ id: 'user-sec-1', email: 'sec@example.com', fullName: 'Sec 1' }])
      .mockResolvedValueOnce([{ id: 'user-sec-2', email: 'sec2@example.com', fullName: 'Sec 2' }]);

    const { ctx, notificationsCreated } = makeMockContext([maintRow, alertWithReason, alertFallback], {
      maintenanceRequest: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'req-1',
          buildingId: 'bldg-1',
          title: 'Leaking pipe',
          status: 'resolved',
          createdBy: 'user-org-1',
          unit: { label: '1A' },
          assignee: null,
        }),
      },
      user: { findMany: userFindMany },
    });

    await runDeliverOutbox(ctx, {
      emailSender: null,
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(userFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          memberships: { some: { orgId: 'org-1', status: 'active' } },
        }),
      }),
    );

    const secReasonNotif = notificationsCreated.find((n) => n.userId === 'user-sec-1');
    const secFallbackNotif = notificationsCreated.find((n) => n.userId === 'user-sec-2');
    expect(secReasonNotif?.body).toBe('Password changed from new IP.');
    expect(secFallbackNotif?.body).toContain('A security event occurred on your account');
    expect(secFallbackNotif?.body).not.toContain('Reuse of a rotated');
  });

  it('treats socket emits as best effort: throwing emitter completes row done on first tick with 1x email/push/in-app', async () => {
    const row = makeOutboxRow({ id: 'outbox-emit-throw' });
    const { ctx, outboxUpdates, notificationsCreated } = makeMockContext([row]);

    const sendMail = vi.fn().mockResolvedValue({ messageId: 'm1' });
    const sendNotification = vi.fn().mockResolvedValue({ statusCode: 201 });
    const throwingEmitter = {
      to: () => ({
        emit: () => {
          throw new Error('sync emitter crash secret=hide_me');
        },
      }),
    };

    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: { sendNotification },
      emitter: throwingEmitter,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(notificationsCreated).toHaveLength(1);
    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendNotification).toHaveBeenCalledOnce();
    expect(ctx.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ outboxId: 'outbox-emit-throw' }),
      'Socket emit failed; continuing',
    );
    const doneUpdate = outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done');
    expect(doneUpdate).toBeDefined();
  });

  it('guards default Redis emitter publish rejections and logs warning without payload', async () => {
    const row = makeOutboxRow({ id: 'outbox-redis-reject' });
    const { ctx, outboxUpdates } = makeMockContext([row]);
    ctx.redis = {
      publish: vi.fn().mockRejectedValue(new Error('Redis publish ECONNRESET')),
    } as never;

    const sendMail = vi.fn().mockResolvedValue({ messageId: 'm1' });
    const stats = await runDeliverOutbox(ctx, {
      emailSender: { sendMail },
      pushSender: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(ctx.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ errName: 'Error', errMessage: 'Redis publish ECONNRESET' }),
      'Socket emit publish failed',
    );
    const warnJson = JSON.stringify((ctx.logger.warn as ReturnType<typeof vi.fn>).mock.calls);
    expect(warnJson).not.toContain('tenant1@example.com');
    expect(outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done')).toBeDefined();
  });

  it('refreshes lockedAt per row at row start and uses the refreshed token for subsequent CAS writes', async () => {
    const claimLock = new Date('2026-12-05T10:00:00Z');
    const rowLock = new Date('2026-12-05T10:04:00Z');
    const row = makeOutboxRow({ id: 'outbox-refresh-lock', lockedAt: claimLock });
    const { ctx, outboxUpdates } = makeMockContext([row]);

    const stats = await runDeliverOutbox(ctx, {
      emailSender: null,
      pushSender: null,
      emitter: null,
      now: () => rowLock,
    });

    expect(stats.delivered).toBe(1);
    expect(outboxUpdates[0]).toEqual({
      where: { id: 'outbox-refresh-lock', status: 'processing', lockedAt: claimLock },
      data: { lockedAt: rowLock },
    });
    const doneUpdate = outboxUpdates.find((u) => (u.data as Record<string, unknown>).status === 'done');
    expect(doneUpdate).toMatchObject({
      where: { id: 'outbox-refresh-lock', status: 'processing', lockedAt: rowLock },
    });
  });

  it('sets per-role maintenance links (/c/maintenance vs /l/maintenance)', async () => {
    const createdRow = makeOutboxRow({
      id: 'outbox-maint-created',
      type: 'maintenance.created',
      payload: {
        requestId: 'req-1',
        buildingId: 'bldg-1',
        title: 'Leaking pipe',
        unitLabel: '1A',
        link: '/l/maintenance?request=req-1',
      },
    });
    const updatedRow = makeOutboxRow({
      id: 'outbox-maint-updated',
      type: 'maintenance.updated',
      payload: {
        requestId: 'req-1',
        buildingId: 'bldg-1',
        title: 'Leaking pipe',
        unitLabel: '1A',
        status: 'open',
        link: '/l/maintenance?request=req-1',
        recipientUserIds: ['user-care-1', 'user-landlord-1'],
      },
    });

    const { ctx, notificationsCreated } = makeMockContext([createdRow, updatedRow], {
      maintenanceRequest: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'req-1',
          buildingId: 'bldg-1',
          title: 'Leaking pipe',
          status: 'open',
          createdBy: 'user-tenant-1',
          unit: { label: '1A' },
          assignee: null,
        }),
      },
      membership: {
        findMany: vi.fn().mockResolvedValue([
          {
            userId: 'user-landlord-1',
            role: 'landlord',
            user: {
              id: 'user-landlord-1',
              email: 'landlord@example.com',
              fullName: 'Landlord',
              deletedAt: null,
            },
          },
          {
            userId: 'user-care-1',
            role: 'caretaker',
            user: {
              id: 'user-care-1',
              email: 'caretaker@example.com',
              fullName: 'Caretaker',
              deletedAt: null,
            },
          },
        ]),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'user-care-1', email: 'caretaker@example.com', fullName: 'Caretaker' },
          { id: 'user-landlord-1', email: 'landlord@example.com', fullName: 'Landlord' },
        ]),
      },
      pushSubscription: { findMany: vi.fn().mockResolvedValue([]) },
    });

    const stats = await runDeliverOutbox(ctx, {
      emailSender: null,
      pushSender: null,
      emitter: null,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    expect(stats.delivered).toBe(2);
    expect(notificationsCreated).toHaveLength(4);
    expect(notificationsCreated.filter((n) => n.userId === 'user-care-1').map((n) => n.link)).toEqual([
      '/c/maintenance?request=req-1',
      '/c/maintenance?request=req-1',
    ]);
    expect(notificationsCreated.filter((n) => n.userId === 'user-landlord-1').map((n) => n.link)).toEqual([
      '/l/maintenance?request=req-1',
      '/l/maintenance?request=req-1',
    ]);
  });

  it('#36: payment events go to the landlord room and the lease building staff room only', async () => {
    const row = makeOutboxRow({
      type: 'payment.confirmed',
      payload: { paymentId: 'pay-1', leaseId: 'lease-1', orgId: 'org-1' },
    });
    const { ctx } = makeMockContext([row], {
      payment: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'pay-1',
          leaseId: 'lease-1',
          status: 'confirmed',
          amountPoisha: BigInt(1500000),
          method: 'cash',
          receipt: { number: 'R-1' },
          submittedBy: 'user-tenant-1',
          rejectedReason: null,
          voidReason: null,
        }),
      },
    });
    const emitted: Array<{ rooms: string[]; event: string }> = [];
    const emitter = {
      to: (target: string | string[]) => ({
        emit: (event: string) => emitted.push({ rooms: [target].flat(), event }),
      }),
    };

    await runDeliverOutbox(ctx, {
      emailSender: null,
      pushSender: null,
      emitter,
      now: () => new Date('2026-12-05T10:00:00Z'),
    });

    const rooms = emitted.filter((e) => e.event === 'payment:updated').flatMap((e) => e.rooms);
    expect(rooms.sort()).toEqual(['building:bldg-1:staff', 'org:org-1:landlord', 'user:user-tenant-1']);
    // a caretaker of another building (building:bldg-2:staff) or one sitting in org:org-1 gets nothing
    expect(
      emitted.some((e) => e.rooms.includes('org:org-1') || e.rooms.includes('building:bldg-2:staff')),
    ).toBe(false);
  });

  it('#43: the notice.posted expiry check uses the injected clock, not wall-clock time', async () => {
    const notice = {
      id: 'notice-1',
      orgId: 'org-1',
      buildingId: 'bldg-1',
      title: 'Water off',
      body: 'Tank cleaning on Friday',
      building: { name: 'Rahman Villa' },
    };
    const row = makeOutboxRow({
      type: 'notice.posted',
      payload: { noticeId: 'notice-1', orgId: 'org-1', recipientUserIds: ['user-tenant-1'] },
    });
    const run = async (now: string, expiresAt: string) => {
      const { ctx, notificationsCreated } = makeMockContext([row], {
        notice: { findFirst: vi.fn().mockResolvedValue({ ...notice, expiresAt: new Date(expiresAt) }) },
        user: {
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'user-tenant-1', email: 'tenant1@example.com', fullName: 'Karim' }]),
        },
      });
      const stats = await runDeliverOutbox(ctx, {
        emailSender: null,
        pushSender: null,
        emitter: null,
        now: () => new Date(now),
      });
      return { stats, notificationsCreated };
    };

    // Expired relative to the injected clock but not to wall-clock time: skipped
    const expired = await run('2040-01-01T12:00:00Z', '2040-01-01T12:00:00Z');
    expect(expired.stats).toMatchObject({ delivered: 0, skipped: 1 });
    expect(expired.notificationsCreated).toHaveLength(0);

    // Not yet expired relative to the injected clock although wall-clock time is past it: delivered
    const live = await run('2020-01-01T11:59:00Z', '2020-01-01T12:00:00Z');
    expect(live.stats.delivered).toBe(1);
    expect(live.notificationsCreated).toHaveLength(1);
  });
});
