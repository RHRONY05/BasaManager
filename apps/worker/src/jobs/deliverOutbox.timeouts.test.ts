import { describe, it, expect, vi, beforeEach } from 'vitest';

const { createTransportMock, sendMailMock, sendNotificationMock, setVapidDetailsMock } = vi.hoisted(() => {
  const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'm-timeout' });
  return {
    sendMailMock,
    createTransportMock: vi.fn(() => ({
      sendMail: sendMailMock,
    })),
    sendNotificationMock: vi.fn().mockResolvedValue({ statusCode: 201 }),
    setVapidDetailsMock: vi.fn(),
  };
});

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

vi.mock('web-push', () => ({
  setVapidDetails: setVapidDetailsMock,
  sendNotification: sendNotificationMock,
}));

import { runDeliverOutbox, type ClaimedOutboxRow } from './deliverOutbox.js';
import type { JobContext } from './index.js';

describe('deliverOutbox transport timeouts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('configures 20s SMTP timeouts on nodemailer and 10s timeout on web-push', async () => {
    const row: ClaimedOutboxRow = {
      id: 'outbox-timeout-1',
      orgId: 'org-1',
      type: 'bill.issued',
      payload: { billId: 'bill-1', leaseId: 'lease-1', orgId: 'org-1' },
      status: 'processing',
      attempts: 0,
      nextAttemptAt: new Date('2026-12-05T10:00:00Z'),
      lastError: null,
      lockedAt: new Date('2026-12-05T10:00:00Z'),
      createdAt: new Date('2026-12-05T09:59:00Z'),
    };

    const mockTx = {
      $executeRaw: vi.fn().mockResolvedValue(0),
      $queryRaw: vi.fn().mockResolvedValue([row]),
      organization: {
        findFirst: vi.fn().mockResolvedValue({ status: 'active', name: 'Rahman Properties' }),
      },
      bill: {
        findFirst: vi.fn().mockResolvedValue({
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
        findFirst: vi.fn().mockResolvedValue({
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
      notificationPreference: { findMany: vi.fn().mockResolvedValue([]) },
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
        update: vi.fn().mockResolvedValue({}),
      },
      notification: {
        create: vi.fn().mockResolvedValue({
          id: 'notif-1',
          userId: 'user-tenant-1',
          title: 'New bill issued',
          link: '/t/bills/bill-1',
        }),
      },
      outboxMessage: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const ctx = {
      prisma: {
        $tx: vi.fn().mockImplementation((_auth, fn) => fn(mockTx)),
      },
      redis: {} as never,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      env: {
        APP_ENV: 'staging',
        SMTP_URL: 'smtps://user:pass@smtp.resend.com:465',
        VAPID_PUBLIC_KEY: 'test-pub',
        VAPID_PRIVATE_KEY: 'test-priv',
        VAPID_SUBJECT: 'mailto:admin@example.com',
      },
      now: () => new Date('2026-12-05T10:00:00Z'),
    } as unknown as JobContext;

    const stats = await runDeliverOutbox(ctx, { emitter: null });
    expect(stats).toEqual({ claimed: 1, delivered: 1, skipped: 0, retried: 0, failed: 0 });
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    expect(createTransportMock).toHaveBeenCalledWith({
      url: 'smtps://user:pass@smtp.resend.com:465',
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 20_000,
    });
    expect(setVapidDetailsMock).toHaveBeenCalledWith('mailto:admin@example.com', 'test-pub', 'test-priv');
    expect(sendNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1' }),
      expect.any(String),
      { timeout: 10_000 },
    );
  });
});
