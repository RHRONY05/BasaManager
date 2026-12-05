import { AUTO_CLOSE_DAYS, shouldAutoClose, type MaintenanceStatus } from '@bm/domain';
import { withJobLock } from '../lib/jobLock.js';
import type { Job, JobContext } from './index.js';

const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';
const AUTO_CLOSE_NOTE = 'Closed automatically after 7 days';

export async function runAutoCloseRequests(
  ctx: JobContext,
): Promise<{ evaluated: number; closed: number; failed: number }> {
  const currentDate = ctx.now ? ctx.now() : new Date();
  const cutoff = new Date(currentDate.getTime() - AUTO_CLOSE_DAYS * 24 * 60 * 60 * 1000);

  const candidates = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) => {
      return tx.maintenanceRequest.findMany({
        where: {
          status: 'resolved',
          resolvedAt: { lte: cutoff },
          org: { status: 'active' },
        },
        select: {
          id: true,
          orgId: true,
        },
      });
    },
  );

  let closedCount = 0;
  let failedCount = 0;

  for (const candidate of candidates) {
    try {
      await ctx.prisma.$tx(
        { orgId: candidate.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM maintenance_requests
            WHERE org_id = ${candidate.orgId}::uuid AND id = ${candidate.id}::uuid
            FOR UPDATE
          `;

          const freshReq = await tx.maintenanceRequest.findFirst({
            where: { id: candidate.id, orgId: candidate.orgId },
            include: {
              org: { select: { status: true } },
              unit: { select: { label: true } },
              lease: {
                include: {
                  tenants: {
                    include: {
                      membership: { select: { status: true, userId: true } },
                    },
                  },
                },
              },
            },
          });

          if (!freshReq || freshReq.org?.status === 'suspended') {
            return;
          }

          if (!shouldAutoClose(freshReq.status as MaintenanceStatus, freshReq.resolvedAt, currentDate)) {
            return;
          }

          await tx.maintenanceRequest.update({
            where: { id: freshReq.id },
            data: {
              status: 'closed',
              closedAt: currentDate,
              updatedAt: currentDate,
            },
          });

          await tx.maintenanceEvent.create({
            data: {
              orgId: freshReq.orgId,
              requestId: freshReq.id,
              actorId: freshReq.createdBy,
              kind: 'status',
              fromStatus: 'resolved',
              toStatus: 'closed',
              body: AUTO_CLOSE_NOTE,
              createdAt: currentDate,
            },
          });

          const tenantUserIds = [
            ...new Set(
              freshReq.lease.tenants
                .filter((lt) => lt.membership.status === 'active')
                .map((lt) => lt.membership.userId),
            ),
          ];
          const recipientUserIds = tenantUserIds.length > 0 ? tenantUserIds : [freshReq.createdBy];

          await tx.outboxMessage.createMany({
            data: [
              {
                orgId: freshReq.orgId,
                type: 'maintenance.updated',
                payload: {
                  requestId: freshReq.id,
                  buildingId: freshReq.buildingId,
                  status: 'closed',
                  title: freshReq.title,
                  unitLabel: freshReq.unit.label,
                  body: AUTO_CLOSE_NOTE,
                  link: `/t/requests/${freshReq.id}`,
                  recipientUserIds,
                },
              },
            ],
          });

          closedCount++;
        },
      );
    } catch (err) {
      failedCount++;
      ctx.logger.error({ err, requestId: candidate.id }, 'Failed to auto-close maintenance request');
    }
  }

  await ctx.prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
    await tx.jobRun.create({
      data: {
        job: 'autoCloseRequests',
        status: failedCount > 0 ? 'failed' : 'ok',
        details: {
          evaluated: candidates.length,
          closed: closedCount,
          failed: failedCount,
        },
      },
    });
  });

  return { evaluated: candidates.length, closed: closedCount, failed: failedCount };
}

export const autoCloseRequestsJob: Job = {
  name: 'autoCloseRequests',
  // Daily at 01:00 Asia/Dhaka time
  schedule: '0 1 * * *',
  ttlMs: 120_000,
  run: async (ctx) => {
    await withJobLock(ctx.redis, autoCloseRequestsJob.name, autoCloseRequestsJob.ttlMs, async () => {
      ctx.logger.info('Running autoCloseRequests job...');
      const stats = await runAutoCloseRequests(ctx);
      ctx.logger.info(stats, 'autoCloseRequests job completed');
    });
  },
};
