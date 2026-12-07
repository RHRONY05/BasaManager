import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { createLogger } from './logger';

const logger = createLogger({ level: 'info' });

/** Mails the app may send to one address per window (V16 M1, 04-API.md "Mail limits"). */
export const MAIL_PER_RECIPIENT_LIMIT = 3;
export const MAIL_PER_RECIPIENT_WINDOW_SECONDS = 60 * 60;
/** "Account locked" alerts per address per window: a separate budget so they never use up reset/verify mails. */
export const LOCK_ALERT_PER_RECIPIENT_LIMIT = 1;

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
 * INCR and, on the first hit, EXPIRE in one atomic step: a crash or a lost connection between two separate
 * commands could otherwise leave a counter without a TTL (a permanent block for that address).
 */
const INCR_WITH_WINDOW = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

export interface MailLimiterOptions {
  /** Redis key prefix; the key is `<prefix><sha256(email)>`. */
  prefix?: string;
  limit?: number;
  windowSeconds?: number;
}

/**
 * Redis counter `rl:mail:<sha256(email)>` (the address itself is never stored), 3 per hour by default. The
 * window starts with the first mail. If Redis is down the mail is allowed (logged): the per-IP limiters still
 * apply. `createLockAlertLimiter` is the same counter under `rl:mail:alert:`, 1 per hour.
 */
export function createMailLimiter(redis: Redis, options: MailLimiterOptions = {}): MailLimiter {
  const prefix = options.prefix ?? 'rl:mail:';
  const limit = options.limit ?? MAIL_PER_RECIPIENT_LIMIT;
  const windowSeconds = options.windowSeconds ?? MAIL_PER_RECIPIENT_WINDOW_SECONDS;
  return {
    async allow(email: string): Promise<boolean> {
      const hash = createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
      try {
        const count = Number(await redis.eval(INCR_WITH_WINDOW, 1, `${prefix}${hash}`, windowSeconds));
        return count <= limit;
      } catch (err: unknown) {
        logger.warn({ err }, 'mail limiter unavailable; allowing the mail');
        return true;
      }
    },
  };
}

/** Budget for "Account locked" alerts (V16 review #10): `rl:mail:alert:<sha256(email)>`, 1 per hour. */
export function createLockAlertLimiter(redis: Redis): MailLimiter {
  return createMailLimiter(redis, { prefix: 'rl:mail:alert:', limit: LOCK_ALERT_PER_RECIPIENT_LIMIT });
}
