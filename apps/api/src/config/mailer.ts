import nodemailer, { type Transporter } from 'nodemailer';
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

/**
 * In-process outbox email deliverer for test runs.
 * Sends synchronously only when APP_ENV === 'test'; in dev/staging/prod the worker's
 * deliverOutbox job handles delivery asynchronously.
 */
export async function deliverOutboxNow(
  messages: Array<{ type: string; payload: Record<string, unknown> }>,
): Promise<void> {
  if (env.APP_ENV !== 'test') return;
  const mailer = getTransporter();
  if (!mailer) return;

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
      }
    } catch (err) {
      logger.warn({ err, type: msg.type }, 'mail send failed');
    }
  }
}
