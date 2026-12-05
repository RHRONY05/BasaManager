import { AUTO_CLOSE_DAYS, AUTO_CLOSE_NOTE, shouldAutoClose, type MaintenanceStatus } from '@bm/domain';
import { withJobLock } from '../lib/jobLock.js';
import { createGuardedEmitter, sanitizeError, type SocketEmitter } from '../lib/socketEmitter.js';
import type { Job, JobContext } from './index.js';

const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';

export interface AutoCloseRequestsDeps {
  /** Socket.io emitter; defaults to the guarded Redis emitter built from `ctx.redis`. */
  emitter?: SocketEmitter | null;
}

interface ClosedRequest {
  orgId: string;
  requestId: string;
  buildingId: string;
  eventId: string;
}

/**
 * Same rooms as the API's `emitMaintenanceUpdated` (apps/api/src/realtime/emit.ts): the request room, the org's
 * landlord room and the building's staff room. Never the shared `building:<id>` room (#36).
 */
function maintenanceUpdatedRooms(c: ClosedRequest): string[] {
  return [`request:${c.requestId}`, `org:${c.orgId}:landlord`, `building:${c.buildingId}:staff`];
}

export async function runAutoCloseRequests(
  ctx: JobContext,
  deps?: AutoCloseRequestsDeps,
): Promise<{ evaluated: number; closed: number; failed: number }> {
  const emitter = deps && 'emitter' in deps ? (deps.emitter ?? null) : createGuardedEmitter(ctx);
  const closedRequests: ClosedRequest[] = [];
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
      const closed = await ctx.prisma.$tx(
        { orgId: candidate.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx): Promise<ClosedRequest | null> => {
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
            return null;
          }

          if (!shouldAutoClose(freshReq.status as MaintenanceStatus, freshReq.resolvedAt, currentDate)) {
            return null;
          }

          await tx.maintenanceRequest.update({
            where: { id: freshReq.id },
            data: {
              status: 'closed',
              closedAt: currentDate,
              updatedAt: currentDate,
            },
          });

          const event = await tx.maintenanceEvent.create({
            select: { id: true },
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
          return {
            orgId: freshReq.orgId,
            requestId: freshReq.id,
            buildingId: freshReq.buildingId,
            eventId: event.id,
          };
        },
      );
      if (closed) closedRequests.push(closed);
    } catch (err) {
      failedCount++;
      ctx.logger.error({ err, requestId: candidate.id }, 'Failed to auto-close maintenance request');
    }
  }

  // After commit, tell open pages (tenant detail, board, drawers) so they drop Close/Reopen (#41). Best effort.
  if (emitter) {
    for (const c of closedRequests) {
      try {
        for (const room of maintenanceUpdatedRooms(c)) {
          emitter.to(room).emit('maintenance:updated', {
            requestId: c.requestId,
            status: 'closed',
            eventId: c.eventId,
          });
        }
      } catch (err) {
        ctx.logger.warn(
          { requestId: c.requestId, errMessage: sanitizeError(err) },
          'maintenance:updated emit failed; continuing',
        );
      }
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
