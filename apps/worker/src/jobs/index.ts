import { activateDueLeasesJob } from './activateDueLeases.js';
import { generateBillsJob } from './generateBills.js';
import { applyLateFeesJob } from './applyLateFees.js';
import { issueRemindersJob } from './issueReminders.js';
import { renderReceiptsJob } from './renderReceipts.js';
import { renderStatementsJob } from './renderStatements.js';
import { monthlyStatementsJob } from './monthlyStatements.js';
import { recheckPaymentIntentsJob } from './recheckPaymentIntents.js';
import { autoCloseRequestsJob } from './autoCloseRequests.js';
import { deliverOutboxJob } from './deliverOutbox.js';
import { retentionJob } from './retention.js';
import type { Db } from '@bm/api/config/db';
import type { RedisClient } from '@bm/api/config/redis';
import type { Env } from '@bm/api/config/env';
import type { Logger } from 'pino';

export type WorkerEnv = Pick<Env, 'APP_ENV'> &
  Partial<
    Pick<
      Env,
      | 'STORAGE_DRIVER'
      | 'SMTP_URL'
      | 'MAIL_FROM'
      | 'APP_URL'
      | 'VAPID_PUBLIC_KEY'
      | 'VAPID_PRIVATE_KEY'
      | 'VAPID_SUBJECT'
    >
  >;

export interface JobContext {
  prisma: Db;
  redis: RedisClient;
  logger: Logger;
  env?: WorkerEnv;
  now?: () => Date;
}

export interface Job {
  name: string;
  schedule: string;
  ttlMs: number;
  run: (ctx: JobContext) => Promise<void>;
}

export { activateDueLeasesJob } from './activateDueLeases.js';
export { generateBillsJob } from './generateBills.js';
export { applyLateFeesJob } from './applyLateFees.js';
export { issueRemindersJob } from './issueReminders.js';
export { renderReceiptsJob } from './renderReceipts.js';
export { renderStatementsJob } from './renderStatements.js';
export { monthlyStatementsJob } from './monthlyStatements.js';
export { recheckPaymentIntentsJob } from './recheckPaymentIntents.js';
export { autoCloseRequestsJob } from './autoCloseRequests.js';
export { deliverOutboxJob } from './deliverOutbox.js';
export { retentionJob } from './retention.js';

/**
 * Registry of background worker jobs.
 */
export const jobs: Job[] = [
  activateDueLeasesJob,
  generateBillsJob,
  applyLateFeesJob,
  issueRemindersJob,
  renderReceiptsJob,
  renderStatementsJob,
  monthlyStatementsJob,
  recheckPaymentIntentsJob,
  autoCloseRequestsJob,
  deliverOutboxJob,
  retentionJob,
];
