import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { sendMailMock, createTransportMock, pgMocks } = vi.hoisted(() => ({
  sendMailMock: vi.fn().mockResolvedValue({ messageId: 'm1' }),
  createTransportMock: vi.fn(),
  pgMocks: {
    connect: vi.fn().mockResolvedValue(undefined),
    query: vi.fn().mockResolvedValue({ rowCount: 1 }),
    end: vi.fn().mockResolvedValue(undefined),
    constructorCalls: [] as string[],
  },
}));

createTransportMock.mockImplementation(() => ({ sendMail: sendMailMock }));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock,
  },
}));

vi.mock('pg', () => ({
  default: {
    Client: class MockPgClient {
      constructor(opts: { connectionString: string }) {
        pgMocks.constructorCalls.push(opts.connectionString);
      }
      connect = pgMocks.connect;
      query = pgMocks.query;
      end = pgMocks.end;
    },
  },
}));

describe('mailer', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.APP_ENV = 'test';
    process.env.APP_URL = 'http://localhost:5173';
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.COOKIE_SECURE = 'false';
    delete process.env.SMTP_URL;
    delete process.env.DATABASE_WORKER_URL;
    pgMocks.constructorCalls.length = 0;
    sendMailMock.mockResolvedValue({ messageId: 'm1' });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('handles deliverOutboxNow with empty messages or when SMTP is not configured', async () => {
    const { deliverOutboxNow } = await import('./mailer');
    await expect(deliverOutboxNow([])).resolves.toBeUndefined();
    await expect(
      deliverOutboxNow([{ type: 'user.security_alert', payload: { email: 'test@example.com' } }]),
    ).resolves.toBeUndefined();
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it('sends synchronously when APP_ENV is test and SMTP_URL is configured', async () => {
    process.env.APP_ENV = 'test';
    process.env.SMTP_URL = 'smtp://localhost:1025';
    const { deliverOutboxNow } = await import('./mailer');

    await deliverOutboxNow([
      {
        type: 'user.verify_email',
        payload: { email: 'test@example.com', token: 'tok-123' },
      },
    ]);

    expect(createTransportMock).toHaveBeenCalledWith('smtp://localhost:1025');
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'test@example.com',
      }),
    );
  });

  it.each(['dev', 'staging', 'prod'] as const)(
    'returns immediately without sending when APP_ENV is %s',
    async (appEnv) => {
      process.env.APP_ENV = appEnv;
      process.env.SMTP_URL = 'smtp://localhost:1025';
      process.env.COOKIE_SECURE = appEnv === 'dev' ? 'false' : 'true';
      if (appEnv !== 'dev') {
        // V16 L2: staging/prod refuse to start without their own secrets
        process.env.JWT_SECRET = 'live-only-jwt-secret-0123456789abcdef0123456789';
        process.env.STORAGE_URL_SECRET = 'live-only-storage-secret-0123456789abcdef';
      }
      const { deliverOutboxNow } = await import('./mailer');

      await deliverOutboxNow([
        {
          type: 'user.verify_email',
          payload: { email: 'test@example.com', token: 'tok-123' },
        },
      ]);

      expect(createTransportMock).not.toHaveBeenCalled();
      expect(sendMailMock).not.toHaveBeenCalled();
    },
  );

  it('marks successfully sent test outbox rows done via bm_worker and leaves failed sends pending', async () => {
    process.env.APP_ENV = 'test';
    process.env.SMTP_URL = 'smtp://localhost:1026';
    process.env.DATABASE_WORKER_URL = 'postgresql://bm_worker:bm_worker_dev@localhost:5433/basamanager_test';
    sendMailMock
      .mockResolvedValueOnce({ messageId: 'ok-1' })
      .mockRejectedValueOnce(new Error('temporary smtp glitch'));

    const { deliverOutboxNow } = await import('./mailer');

    await deliverOutboxNow([
      { type: 'user.verify_email', payload: { userId: 'u-1', email: 'ok@example.com', token: 't-ok' } },
      { type: 'user.password_reset', payload: { userId: 'u-2', email: 'fail@example.com', token: 't-fail' } },
    ]);

    expect(pgMocks.constructorCalls).toEqual([
      'postgresql://bm_worker:bm_worker_dev@localhost:5433/basamanager_test',
    ]);
    expect(pgMocks.connect).toHaveBeenCalledTimes(1);
    expect(pgMocks.query).toHaveBeenCalledTimes(1);
    expect(pgMocks.query).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'done'::outbox_status"),
      ['user.verify_email', JSON.stringify({ userId: 'u-1', email: 'ok@example.com', token: 't-ok' })],
    );
    expect(pgMocks.end).toHaveBeenCalledTimes(1);
  });
});
