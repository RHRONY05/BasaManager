import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'm1' });
const createTransportMock = vi.fn(() => ({ sendMail: sendMailMock }));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: createTransportMock,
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
});
