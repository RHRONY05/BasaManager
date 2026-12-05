import crypto from 'node:crypto';
import { withJobLock } from '../lib/jobLock.js';
import { getDhakaDate } from './generateBills.js';
import type { Job, JobContext } from './index.js';

const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';

export function getPreviousMonthString(currentMonthStr: string): string {
  const year = Number(currentMonthStr.slice(0, 4));
  const month = Number(currentMonthStr.slice(5, 7));
  if (month === 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

export async function runMonthlyStatements(ctx: JobContext): Promise<{ statementsQueued: number }> {
  const currentDate = ctx.now ? ctx.now() : new Date();
  const { monthStr } = getDhakaDate(currentDate);
  const targetMonth = getPreviousMonthString(monthStr);
  const appEnv = ctx.env?.APP_ENV || process.env.APP_ENV || 'test';
  const storageDriver = ctx.env?.STORAGE_DRIVER || process.env.STORAGE_DRIVER || 'local';
  const provider = storageDriver === 'cloudinary' ? 'cloudinary' : 'local';

  const buildings = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) => {
      return tx.building.findMany({
        where: {
          archivedAt: null,
          org: { status: 'active' },
        },
        select: {
          id: true,
          orgId: true,
          name: true,
        },
      });
    },
  );

  let statementsQueued = 0;

  for (const building of buildings) {
    try {
      const queued = await ctx.prisma.$tx(
        { orgId: building.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) => {
          const org = await tx.organization.findFirst({
            where: { id: building.orgId },
            select: { status: true },
          });
          if (!org || org.status !== 'active') {
            return false;
          }

          const dedupeKey = `statement:${building.id}:${targetMonth}`;
          // The file id exists before the mail row so the email can deep-link to the PDF the job is rendering.
          const fileId = crypto.randomUUID();
          const monthlyMailPayload = JSON.stringify({
            month: targetMonth,
            buildingId: building.id,
            buildingName: building.name,
            fileId,
            link: `/l/reports?statement=${fileId}&org=${building.orgId}`,
            dedupeKey,
          });

          // Use the existing partial unique index `outbox_reminder_dedupe` so duplicate runs
          // never create orphan placeholder files or duplicate pdf.render jobs.
          const insertedCount = await tx.$executeRaw`
            INSERT INTO outbox (org_id, type, payload, next_attempt_at)
            VALUES (
              ${building.orgId}::uuid,
              'statement.monthly',
              ${monthlyMailPayload}::jsonb,
              ${currentDate}::timestamptz
            )
            ON CONFLICT ((payload->>'dedupeKey')) WHERE payload ? 'dedupeKey' DO NOTHING
          `;

          if (insertedCount === 0) {
            return false;
          }

          const publicId = `basamanager/${appEnv}/org/${building.orgId}/statement_pdf/${fileId}`;

          await tx.file.create({
            data: {
              id: fileId,
              orgId: building.orgId,
              provider,
              publicId,
              resourceType: 'raw',
              format: 'pdf',
              mime: 'application/pdf',
              sizeBytes: 0,
              sha256: '',
              kind: 'statement_pdf',
              uploadedBy: null,
            },
          });

          await tx.outboxMessage.createMany({
            data: [
              {
                orgId: building.orgId,
                type: 'pdf.render',
                payload: {
                  fileId,
                  kind: 'statement_pdf',
                  buildingId: building.id,
                  month: targetMonth,
                },
                nextAttemptAt: currentDate,
              },
            ],
          });

          return true;
        },
      );

      if (queued) {
        statementsQueued++;
      }
    } catch (err) {
      ctx.logger.error(
        { err, buildingId: building.id, orgId: building.orgId, month: targetMonth },
        'Failed to queue monthly statement',
      );
    }
  }

  await ctx.prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
    await tx.jobRun.create({
      data: {
        job: 'monthlyStatements',
        status: 'ok',
        details: {
          month: targetMonth,
          buildingsEvaluated: buildings.length,
          statementsQueued,
        },
      },
    });
  });

  return { statementsQueued };
}

export const monthlyStatementsJob: Job = {
  name: 'monthlyStatements',
  // 1st of every month at 06:00 Asia/Dhaka time
  schedule: '0 6 1 * *',
  ttlMs: 120_000,
  run: async (ctx) => {
    await withJobLock(ctx.redis, monthlyStatementsJob.name, monthlyStatementsJob.ttlMs, async () => {
      ctx.logger.info('Running monthlyStatements job...');
      const stats = await runMonthlyStatements(ctx);
      ctx.logger.info(stats, 'monthlyStatements job completed');
    });
  },
};
