import type { Job, JobContext } from './index.js';
import { withJobLock } from '../lib/jobLock.js';
import { getDhakaDate } from './generateBills.js';

const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';

export type ReminderKind = 'before' | 'due' | 'overdue1' | 'overdue7';

const REMINDER_DEDUPE_TTL_SECONDS = 2_592_000; // 30 days

const OFFSET_TO_KIND = new Map<number, ReminderKind>([
  [-3, 'before'],
  [0, 'due'],
  [1, 'overdue1'],
  [7, 'overdue7'],
]);

export function diffCalendarDays(todayStr: string, dueDateStr: string): number {
  const [ty = 0, tm = 1, td = 1] = todayStr.split('-').map(Number);
  const [dy = 0, dm = 1, dd = 1] = dueDateStr.split('-').map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  const dueUtc = Date.UTC(dy, dm - 1, dd);
  return Math.round((todayUtc - dueUtc) / 86_400_000);
}

export function reminderKindForOffset(diffDays: number): ReminderKind | undefined {
  return OFFSET_TO_KIND.get(diffDays);
}

export async function runIssueReminders(
  ctx: JobContext,
): Promise<{ evaluated: number; queued: number; skipped: number }> {
  const currentDate = ctx.now ? ctx.now() : new Date();
  const { todayStr } = getDhakaDate(currentDate);

  const candidateBills = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) => {
      return tx.bill.findMany({
        where: {
          status: { in: ['issued', 'partially_paid'] },
          totalPoisha: { gt: tx.bill.fields.paidPoisha },
          lease: {
            org: {
              status: 'active',
            },
          },
        },
        select: {
          id: true,
          orgId: true,
          leaseId: true,
          dueDate: true,
          totalPoisha: true,
          paidPoisha: true,
          lease: {
            select: {
              org: {
                select: {
                  status: true,
                },
              },
            },
          },
        },
      });
    },
  );

  let queued = 0;
  let skipped = 0;

  for (const bill of candidateBills) {
    if (bill.lease?.org?.status === 'suspended') {
      skipped++;
      continue;
    }

    if (bill.totalPoisha <= bill.paidPoisha) {
      skipped++;
      continue;
    }

    const dueDateStr =
      bill.dueDate instanceof Date
        ? bill.dueDate.toISOString().slice(0, 10)
        : String(bill.dueDate).slice(0, 10);

    const diffDays = diffCalendarDays(todayStr, dueDateStr);
    const kind = reminderKindForOffset(diffDays);
    if (!kind) {
      continue;
    }

    const dedupeKey = `${bill.id}:${kind}`;
    const redisKey = `reminder:sent:${dedupeKey}`;

    const acquired = await ctx.redis.set(redisKey, '1', 'EX', REMINDER_DEDUPE_TTL_SECONDS, 'NX');
    if (acquired !== 'OK') {
      skipped++;
      continue;
    }

    try {
      const inserted = await ctx.prisma.$tx(
        { orgId: bill.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) => {
          const existing = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id
            FROM outbox
            WHERE type = 'bill.reminder'
              AND payload->>'dedupeKey' = ${dedupeKey}
            LIMIT 1
          `;

          if (existing.length > 0) {
            return false;
          }

          await tx.outboxMessage.createMany({
            data: [
              {
                orgId: bill.orgId,
                type: 'bill.reminder',
                payload: {
                  billId: bill.id,
                  leaseId: bill.leaseId,
                  orgId: bill.orgId,
                  kind,
                  dedupeKey,
                },
              },
            ],
          });
          return true;
        },
      );

      if (inserted) {
        queued++;
      } else {
        skipped++;
      }
    } catch (err) {
      await ctx.redis.del(redisKey).catch(() => {});
      ctx.logger.error({ err, billId: bill.id, kind }, 'Failed to queue bill reminder');
    }
  }

  await ctx.prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
    await tx.jobRun.create({
      data: {
        job: 'issueReminders',
        status: 'ok',
        details: {
          evaluated: candidateBills.length,
          queued,
          skipped,
          date: todayStr,
        },
      },
    });
  });

  return { evaluated: candidateBills.length, queued, skipped };
}

export const issueRemindersJob: Job = {
  name: 'issueReminders',
  // Daily at 09:00 Asia/Dhaka time
  schedule: '0 9 * * *',
  ttlMs: 120_000,
  run: async (ctx) => {
    await withJobLock(ctx.redis, issueRemindersJob.name, issueRemindersJob.ttlMs, async () => {
      ctx.logger.info('Running issueReminders job...');
      const stats = await runIssueReminders(ctx);
      ctx.logger.info(stats, 'issueReminders job completed');
    });
  },
};
