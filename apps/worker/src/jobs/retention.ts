import { storage } from '@bm/api/config/storage/index';
import { getDhakaDateString } from '@bm/api/lib/clock';
import { withJobLock } from '../lib/jobLock.js';
import type { Job, JobContext } from './index.js';

const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';
const DOCUMENT_RETENTION_DAYS = 365;
const RETRY_DELETE_BATCH_SIZE = 100;
const ORPHAN_FILE_AGE_MS = 24 * 3_600_000;
const ORPHAN_BATCH_SIZE = 200;
const DAY_MS = 24 * 3_600_000;
const OUTBOX_DONE_RETENTION_DAYS = 30;
const SESSION_EXPIRED_RETENTION_DAYS = 60;
/** The kinds a user can upload. System PDFs (receipt, statement, settlement) are never orphans. */
const USER_UPLOAD_KINDS = ['document', 'maintenance_photo', 'payment_proof'] as const;

export interface RetentionResult {
  documentsDeleted: number;
  orphanFilesDeleted: number;
  outboxRowsDeleted: number;
  sessionsDeleted: number;
  authTokensDeleted: number;
}

export function subtractCalendarDays(ymd: string, days: number): string {
  const [year = 0, month = 1, day = 1] = ymd.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day - days));
  return utc.toISOString().slice(0, 10);
}

/**
 * Documents retention job:
 * 1. Deletes documents (and their files row + stored object) whose lease ended > 365 days before `ctx.now()`.
 * 2. Deletes unattached user uploads (document / maintenance_photo / payment_proof) older than 24 h (#37 part 2).
 * 3. Retries storage object deletion for tombstoned `files` rows (`deletedAt != null && objectDeletedAt == null`).
 * 4. Deletes `done` outbox rows older than 30 days, sessions expired > 60 days ago and expired auth tokens.
 */
export async function runRetention(ctx: JobContext): Promise<RetentionResult> {
  const currentDate = ctx.now ? ctx.now() : new Date();
  const todayDhaka = getDhakaDateString(currentDate);
  const cutoffDateStr = subtractCalendarDays(todayDhaka, DOCUMENT_RETENTION_DAYS);
  const cutoffDate = new Date(`${cutoffDateStr}T00:00:00.000Z`);

  const candidateDocs = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) =>
      tx.document.findMany({
        where: {
          lease: {
            status: { in: ['ended', 'ended_with_dues'] },
            endDate: { not: null, lt: cutoffDate },
            org: { status: 'active' },
          },
        },
        select: {
          id: true,
          orgId: true,
          fileId: true,
        },
      }),
  );

  let documentsDeleted = 0;

  for (const candidate of candidateDocs) {
    try {
      const target = await ctx.prisma.$tx(
        { orgId: candidate.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) => {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM documents WHERE id = ${candidate.id}::uuid AND org_id = ${candidate.orgId}::uuid FOR UPDATE
          `;
          if (locked.length === 0) {
            return null;
          }

          const fresh = await tx.document.findFirst({
            where: {
              id: candidate.id,
              orgId: candidate.orgId,
              lease: {
                status: { in: ['ended', 'ended_with_dues'] },
                endDate: { not: null, lt: cutoffDate },
                org: { status: 'active' },
              },
            },
            select: {
              id: true,
              fileId: true,
              file: {
                select: {
                  publicId: true,
                  resourceType: true,
                },
              },
            },
          });

          if (!fresh) {
            return null;
          }

          await tx.document.delete({ where: { id: fresh.id } });
          await tx.file.update({
            where: { id: fresh.fileId },
            data: { deletedAt: currentDate },
          });

          const resourceType: 'image' | 'raw' = fresh.file.resourceType === 'image' ? 'image' : 'raw';

          return {
            fileId: fresh.fileId,
            publicId: fresh.file.publicId,
            resourceType,
          };
        },
      );

      if (!target) {
        continue;
      }

      try {
        await storage.delete(target.publicId, target.resourceType);
        await ctx.prisma.$tx(
          { orgId: candidate.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            await tx.file.deleteMany({
              where: { id: target.fileId, orgId: candidate.orgId },
            });
          },
        );
        documentsDeleted++;
      } catch (storageErr: unknown) {
        ctx.logger.warn(
          { err: storageErr, documentId: candidate.id, fileId: target.fileId, orgId: candidate.orgId },
          'Retention storage delete failed; tombstone preserved for retry',
        );
      }
    } catch (err: unknown) {
      ctx.logger.error(
        { err, documentId: candidate.id, orgId: candidate.orgId },
        'Failed to purge expired lease document',
      );
    }
  }

  // Unattached uploads: a file nobody references is a form the user abandoned (or an attach that was refused).
  let orphanFilesDeleted = 0;
  const orphanCutoff = new Date(currentDate.getTime() - ORPHAN_FILE_AGE_MS);
  const orphanCandidates = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) =>
      tx.file.findMany({
        where: {
          kind: { in: [...USER_UPLOAD_KINDS] },
          deletedAt: null,
          createdAt: { lte: orphanCutoff },
          org: { status: 'active' },
          documents: { none: {} },
          maintenanceEvents: { none: {} },
          paymentProofs: { none: {} },
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true, orgId: true },
        take: ORPHAN_BATCH_SIZE,
      }),
  );

  for (const candidate of orphanCandidates) {
    try {
      const target = await ctx.prisma.$tx(
        { orgId: candidate.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
        async (tx) => {
          // Same lock the document attach takes, so an attach and this sweep never both win.
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM files
            WHERE id = ${candidate.id}::uuid AND org_id = ${candidate.orgId}::uuid AND deleted_at IS NULL
            FOR UPDATE
          `;
          if (locked.length === 0) {
            return null;
          }
          const fresh = await tx.file.findFirst({
            where: {
              id: candidate.id,
              orgId: candidate.orgId,
              deletedAt: null,
              documents: { none: {} },
              maintenanceEvents: { none: {} },
              paymentProofs: { none: {} },
            },
            select: { id: true, publicId: true, resourceType: true },
          });
          if (!fresh) {
            return null;
          }
          await tx.file.update({ where: { id: fresh.id }, data: { deletedAt: currentDate } });
          const resourceType: 'image' | 'raw' = fresh.resourceType === 'image' ? 'image' : 'raw';
          return { fileId: fresh.id, publicId: fresh.publicId, resourceType };
        },
      );

      if (!target) {
        continue;
      }

      try {
        await storage.delete(target.publicId, target.resourceType);
        await ctx.prisma.$tx(
          { orgId: candidate.orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            await tx.file.deleteMany({ where: { id: target.fileId, orgId: candidate.orgId } });
          },
        );
        orphanFilesDeleted++;
      } catch (storageErr: unknown) {
        ctx.logger.warn(
          { err: storageErr, fileId: target.fileId, orgId: candidate.orgId },
          'Retention orphan storage delete failed; tombstone preserved for retry',
        );
      }
    } catch (err: unknown) {
      ctx.logger.error({ err, fileId: candidate.id, orgId: candidate.orgId }, 'Failed to purge orphan file');
    }
  }

  let objectsRetried = 0;
  let objectRetryFailed = 0;

  const pendingDeletes = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) =>
      tx.file.findMany({
        where: {
          deletedAt: { not: null },
          objectDeletedAt: null,
          org: { status: 'active' },
        },
        orderBy: { deletedAt: 'asc' },
        select: {
          id: true,
          orgId: true,
          kind: true,
          publicId: true,
          resourceType: true,
        },
        take: RETRY_DELETE_BATCH_SIZE,
      }),
  );

  for (const file of pendingDeletes) {
    const resourceType: 'image' | 'raw' = file.resourceType === 'image' ? 'image' : 'raw';
    try {
      await storage.delete(file.publicId, resourceType);
      await ctx.prisma.$tx({ orgId: file.orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
        if (file.kind === 'document') {
          await tx.file.deleteMany({ where: { id: file.id, orgId: file.orgId } });
        } else {
          await tx.file.updateMany({
            where: { id: file.id, orgId: file.orgId, objectDeletedAt: null },
            data: { objectDeletedAt: currentDate },
          });
        }
      });
      objectsRetried++;
    } catch (err: unknown) {
      objectRetryFailed++;
      ctx.logger.warn(
        { err, fileId: file.id, orgId: file.orgId },
        'Retry of tombstoned storage object deletion failed',
      );
    }
  }

  const outboxCutoff = new Date(currentDate.getTime() - OUTBOX_DONE_RETENTION_DAYS * DAY_MS);
  const sessionCutoff = new Date(currentDate.getTime() - SESSION_EXPIRED_RETENTION_DAYS * DAY_MS);
  const housekeeping = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) => {
      // Only `done` rows go: pending, processing and failed stay whatever their age.
      const outbox = await tx.outboxMessage.deleteMany({
        where: { status: 'done', createdAt: { lt: outboxCutoff } },
      });
      const sessions = await tx.session.deleteMany({ where: { expiresAt: { lt: sessionCutoff } } });
      const tokens = await tx.authToken.deleteMany({ where: { expiresAt: { lt: currentDate } } });
      return { outbox: outbox.count, sessions: sessions.count, tokens: tokens.count };
    },
  );
  const result: RetentionResult = {
    documentsDeleted,
    orphanFilesDeleted,
    outboxRowsDeleted: housekeeping.outbox,
    sessionsDeleted: housekeeping.sessions,
    authTokensDeleted: housekeeping.tokens,
  };

  await ctx.prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
    await tx.jobRun.create({
      data: {
        job: 'retention',
        status: 'ok',
        finishedAt: currentDate,
        details: {
          cutoffDateStr,
          candidateDocuments: candidateDocs.length,
          ...result,
          objectsRetried,
          objectRetryFailed,
        },
      },
    });
  });

  return result;
}

export const retentionJob: Job = {
  name: 'retention',
  // Daily at 03:30 Asia/Dhaka time
  schedule: '30 3 * * *',
  ttlMs: 120_000,
  run: async (ctx) => {
    await withJobLock(ctx.redis, retentionJob.name, retentionJob.ttlMs, async () => {
      ctx.logger.info('Running retention job...');
      const stats = await runRetention(ctx);
      ctx.logger.info(stats, 'Retention job completed');
    });
  },
};
