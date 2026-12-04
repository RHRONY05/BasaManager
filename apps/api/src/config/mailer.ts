import nodemailer, { type Transporter } from 'nodemailer';
import pg from 'pg';
import { env } from './env';
import { renderEmail } from '../emails/templates';
import { createLogger } from '../lib/logger';

const logger = createLogger({ level: 'info' });

let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  if (!transporter && env.SMTP_URL) {
    transporter = nodemailer.createTransport(env.SMTP_URL);
  }
  return transporter;
}

async function markTestOutboxRowsDone(
  messages: Array<{ type: string; payload: Record<string, unknown> }>,
): Promise<void> {
  const workerUrl = env.DATABASE_WORKER_URL;
  if (!workerUrl || messages.length === 0) return;

  const client = new pg.Client({ connectionString: workerUrl });
  try {
    await client.connect();
    for (const msg of messages) {
      await client.query(
        `UPDATE outbox
         SET status = 'done'::outbox_status,
             locked_at = NULL,
             updated_at = now()
         WHERE ctid = (
           SELECT ctid
           FROM outbox
           WHERE status = 'pending'::outbox_status
             AND type = $1
             AND payload @> $2::jsonb
           ORDER BY created_at DESC
           LIMIT 1
         )`,
        [msg.type, JSON.stringify(msg.payload)],
      );
    }
  } catch (err) {
    logger.warn({ err }, 'failed to mark test outbox rows done');
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * In-process outbox email deliverer for test runs.
 * Sends synchronously only when APP_ENV === 'test' and marks delivered rows `done` so a later
 * worker run in tests does not send a second copy; in dev/staging/prod the worker delivers.
 */
export async function deliverOutboxNow(
  messages: Array<{ type: string; payload: Record<string, unknown> }>,
): Promise<void> {
  if (env.APP_ENV !== 'test') return;
  const mailer = getTransporter();
  if (!mailer) return;

  const sentMessages: Array<{ type: string; payload: Record<string, unknown> }> = [];
  for (const msg of messages) {
    try {
      const rendered = renderEmail(msg.type, msg.payload, env.APP_URL);
      if (rendered) {
        await mailer.sendMail({
          from: env.MAIL_FROM || 'BasaManager <no-reply@notify.basamanager.rhrony05.me>',
          to: rendered.to,
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        });
        sentMessages.push(msg);
      }
    } catch (err) {
      logger.warn({ err, type: msg.type }, 'mail send failed');
    }
  }

  await markTestOutboxRowsDone(sentMessages);
}
