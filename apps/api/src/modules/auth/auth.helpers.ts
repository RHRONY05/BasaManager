import type { Db } from '../../config/db';
import { ApiError } from '../../lib/ApiError';
import { ErrorCode } from '@bm/shared';
import { verifyPassword } from '../../lib/passwords';
import { deliverOutboxNow } from '../../config/mailer';
import { createLogger } from '../../lib/logger';
import { unlimitedMail, type MailLimiter } from '../../lib/mailLimiter';

const logger = createLogger({ level: 'info' });

export interface UserAuthRecord {
  id: string;
  email: string;
  passwordHash: string | null;
  lockedUntil: Date | null;
  failedLoginCount: number;
  deletedAt: Date | null;
}

/** Wrong passwords in a row that lock the account, and for how long (04-API.md "Login lockout"). */
export const LOCK_AFTER_FAILURES = 5;
export const LOCK_MINUTES = 15;

/** argon2id hash of a random string: verified against when there is no real hash, so timing stays the same. */
const DUMMY_HASH = '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHQ$KIj3ijHkVAnYnt99Bpcr0QdHZdYXEPW4d2+eGsYZ/JU';

/**
 * Sends the "account locked" security alert to the account owner (V16 L1). Outbox row first, like every
 * notification; in tests it is also mailed in-process. Called once per lock (the failure that reaches 5).
 */
async function sendLockAlert(prisma: Db, user: UserAuthRecord, alertLimiter: MailLimiter): Promise<void> {
  // Over the address's alert budget: skip silently (the lock itself still applies).
  if (!(await alertLimiter.allow(user.email))) return;
  const payload = {
    userId: user.id,
    email: user.email,
    alert: 'account_locked',
    reason: `Your account was locked for ${LOCK_MINUTES} minutes after ${LOCK_AFTER_FAILURES} wrong passwords in a row.`,
  };
  await prisma.$tx({ orgId: null, userId: user.id, role: null }, async (tx) => {
    await tx.outboxMessage.createMany({ data: [{ orgId: null, type: 'user.security_alert', payload }] });
  });
  await deliverOutboxNow([{ type: 'user.security_alert', payload }]);
}

/**
 * Checks a password attempt for a user: deleted accounts, the lockout window and the failed-attempt counter.
 *
 * Every refusal is the same 401 INVALID_CREDENTIALS with the same message (V16 L1): a locked account looks
 * exactly like a wrong password from the outside, so the response never tells whether an email exists or is
 * locked. The lock still applies (even the right password is refused until it ends), and the owner gets one
 * security-alert email when it starts.
 */
export async function verifyUserPasswordWithLockout(
  prisma: Db,
  user: UserAuthRecord,
  passwordAttempt: string,
  now: Date,
  opts: {
    /** One message for every refusal of this caller (login: "Invalid email or password"). */
    invalidMessage?: string;
    /** Budget for the "Account locked" alert (`createLockAlertLimiter`: its own 1/hour, V16 review #10). */
    alertLimiter?: MailLimiter;
  } = {},
): Promise<void> {
  const invalidMessage = opts.invalidMessage ?? 'Invalid email or password';
  const alertLimiter = opts.alertLimiter ?? unlimitedMail;
  const invalidCredentials = () => new ApiError(ErrorCode.INVALID_CREDENTIALS, invalidMessage);
  if (user.deletedAt || !user.passwordHash || (user.lockedUntil && user.lockedUntil > now)) {
    // Same argon2 work as a real check, so the answer time does not reveal the reason either.
    await verifyPassword(DUMMY_HASH, passwordAttempt).catch(() => false);
    throw invalidCredentials();
  }

  const isValid = await verifyPassword(user.passwordHash, passwordAttempt);
  if (!isValid) {
    const lockUntil = new Date(now.getTime() + LOCK_MINUTES * 60 * 1000);
    // Row-locked increment: parallel failures are serialised, so exactly one of them reaches the 5th failure.
    const rows = await prisma.$queryRaw<Array<{ failed_login_count: number; locked_until: Date | null }>>`
      update users
      set failed_login_count = case
          when locked_until is not null and locked_until <= ${now}::timestamptz then 1
          else failed_login_count + 1
        end,
        locked_until = case
          when (case when locked_until is not null and locked_until <= ${now}::timestamptz then 1 else failed_login_count + 1 end) >= ${LOCK_AFTER_FAILURES}::int
          then ${lockUntil}::timestamptz
          else null
        end
      where id = ${user.id}::uuid
      returning failed_login_count, locked_until
    `;

    if (rows[0]?.failed_login_count === LOCK_AFTER_FAILURES) {
      // Fire and forget: the alert never delays or changes the answer; a mail problem is only logged.
      void sendLockAlert(prisma, user, alertLimiter).catch((err: unknown) => {
        logger.warn({ err, userId: user.id }, 'lock security alert failed');
      });
    }
    throw invalidCredentials();
  }

  // Success: reset failures
  if (user.failedLoginCount > 0 || user.lockedUntil) {
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null },
    });
  }
}
