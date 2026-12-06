import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { createLogger } from './logger';

const logger = createLogger({ level: 'info' });

/** Mails the app may send to one address per window (V16 M1, 04-API.md "Mail limits"). */
export const MAIL_PER_RECIPIENT_LIMIT = 3;
export const MAIL_PER_RECIPIENT_WINDOW_SECONDS = 60 * 60;

/**
 * Per-recipient mail budget for the mails anyone can trigger (verification, password reset, invites).
 * `allow(email)` takes one slot and says whether the mail may go out. When it says no, the caller skips the
 * mail silently and answers exactly as if it had been sent, so the limit cannot be used to probe addresses.
 */
export interface MailLimiter {
  allow(email: string): Promise<boolean>;
}

/** Always allows: for unit tests and services built without Redis. */
export const unlimitedMail: MailLimiter = { allow: () => Promise.resolve(true) };

/**
 * Redis counter `rl:mail:<sha256(email)>` (the address itself is never stored), 3 per hour. The window starts
 * with the first mail. If Redis is down the mail is allowed (logged): the per-IP limiters still apply.
 */
export function createMailLimiter(redis: Redis): MailLimiter {
  return {
    async allow(email: string): Promise<boolean> {
      const hash = createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
      const key = `rl:mail:${hash}`;
      try {
        await redis.set(key, 0, 'EX', MAIL_PER_RECIPIENT_WINDOW_SECONDS, 'NX');
        const count = await redis.incr(key);
        return count <= MAIL_PER_RECIPIENT_LIMIT;
      } catch (err: unknown) {
        logger.warn({ err }, 'mail limiter unavailable; allowing the mail');
        return true;
      }
    },
  };
}
