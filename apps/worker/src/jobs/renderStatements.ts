import crypto from 'node:crypto';
import puppeteer, { type Browser } from 'puppeteer';
import { z } from 'zod';
import { uuidSchema } from '@bm/shared/api/common';
import { calendarDateSchema } from '@bm/shared/api/reports';
import { yearMonthSchema } from '@bm/shared/api/dashboards';
import { rooms } from '@bm/shared';
import { storage } from '@bm/api/config/storage/index';
import { withJobLock } from '../lib/jobLock.js';
import { createGuardedEmitter, sanitizeError, type SocketEmitter } from '../lib/socketEmitter.js';
import { pdfService } from '../pdf/pdf.service.js';
import { renderSettlementHtml } from '../pdf/settlement.template.js';
import {
  renderBuildingStatementHtml,
  renderLeaseStatementHtml,
  type BuildingStatementUnitRow,
} from '../pdf/statement.template.js';
import { getDhakaDate } from './generateBills.js';
import type { Job, JobContext } from './index.js';

const WORKER_SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000000';
const BATCH_SIZE = 10;
const STALE_LOCK_MS = 5 * 60 * 1000;
const MAX_RENDER_ATTEMPTS = 5;
const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600] as const;

const buildingRenderPayloadSchema = z.object({
  fileId: uuidSchema,
  kind: z.literal('statement_pdf'),
  buildingId: uuidSchema,
  month: yearMonthSchema,
});

const leaseRenderPayloadSchema = z.object({
  fileId: uuidSchema,
  kind: z.literal('statement_pdf'),
  leaseId: uuidSchema,
  from: calendarDateSchema,
  to: calendarDateSchema,
});

const settlementRenderPayloadSchema = z.object({
  fileId: uuidSchema,
  kind: z.literal('settlement'),
  leaseId: uuidSchema,
});

const statementRenderPayloadSchema = z.union([
  buildingRenderPayloadSchema,
  leaseRenderPayloadSchema,
  settlementRenderPayloadSchema,
]);

/** The `leases.settlement_json` written by the end-lease transaction (a LeaseSettlement plus the file id). */
const storedSettlementSchema = z.object({
  moveOutDate: z.string(),
  finalBill: z
    .object({
      lines: z.array(z.object({ kind: z.string(), label: z.string(), amountPoisha: z.number() })),
      totalPoisha: z.number(),
    })
    .nullable(),
  unpaidBills: z.array(z.object({ periodMonth: z.string(), balancePoisha: z.number() })),
  totalDuesPoisha: z.number(),
  depositHeldPoisha: z.number(),
  creditPoisha: z.number(),
  depositAppliedPoisha: z.number().optional(),
  depositRefundedPoisha: z.number().optional(),
  creditRefundedPoisha: z.number().optional(),
  settlementPoisha: z.number(),
  refundPoisha: z.number(),
  amountOwedPoisha: z.number(),
  outcome: z.enum(['refund', 'tenant_owes', 'even']),
});

function parseStoredSettlement(value: unknown) {
  const parsed = storedSettlementSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

interface ClaimedRenderRow {
  id: string;
  orgId: string | null;
  type: string;
  payload: unknown;
  status: string;
  attempts: number;
  lockedAt: Date | null;
  createdAt: Date;
}

export interface RenderStatementsDeps {
  emitter?: SocketEmitter | null;
  renderPdf?: (html: string) => Promise<Buffer>;
}

export interface RenderStatementsStats {
  claimed: number;
  rendered: number;
  skipped: number;
  failed: number;
}

function lockWhere(row: ClaimedRenderRow) {
  return row.lockedAt === null
    ? { id: row.id, status: 'processing' as const, lockedAt: null }
    : { id: row.id, status: 'processing' as const, lockedAt: row.lockedAt };
}

/** "a, b" without repeating a value already in the list. */
function joinUnique(current: string, next: string): string {
  const parts = current.split(', ');
  return parts.includes(next) ? current : `${current}, ${next}`;
}

function getBackoffSeconds(attemptNumber: number): number {
  const index = Math.min(Math.max(0, attemptNumber - 1), BACKOFF_SECONDS.length - 1);
  return BACKOFF_SECONDS[index] ?? 21600;
}

async function markDoneCas(
  prisma: JobContext['prisma'],
  row: ClaimedRenderRow,
  logger: JobContext['logger'],
): Promise<boolean> {
  const res = await prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.outboxMessage.updateMany({
      where: lockWhere(row),
      data: {
        status: 'done',
        lockedAt: null,
        lastError: null,
      },
    }),
  );
  if (res.count === 0) {
    logger.warn({ outboxId: row.id }, 'PDF render outbox lock lost before marking done');
    return false;
  }
  return true;
}

/** Gives a claimed row back to the queue unchanged (no attempt counted), e.g. when its org got suspended. */
async function releaseCas(
  prisma: JobContext['prisma'],
  row: ClaimedRenderRow,
  logger: JobContext['logger'],
): Promise<boolean> {
  const res = await prisma.$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) =>
    tx.outboxMessage.updateMany({
      where: lockWhere(row),
      data: { status: 'pending', lockedAt: null },
    }),
  );
  if (res.count === 0) {
    logger.warn({ outboxId: row.id }, 'Statement render outbox lock lost before release');
    return false;
  }
  return true;
}

export async function runRenderStatements(
  ctx: JobContext,
  deps?: RenderStatementsDeps,
): Promise<RenderStatementsStats> {
  const explicitNow = ctx.now ? ctx.now() : null;
  const now = explicitNow ?? new Date();
  const staleCutoff = explicitNow ? new Date(explicitNow.getTime() - STALE_LOCK_MS) : null;
  const { todayStr } = getDhakaDate(now);
  const emitter = deps && 'emitter' in deps ? (deps.emitter ?? null) : createGuardedEmitter(ctx);

  const claimed = await ctx.prisma.$tx(
    { orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null },
    async (tx) => {
      await tx.$executeRaw`
        UPDATE outbox
        SET attempts = attempts + 1,
            status = CASE
              WHEN attempts + 1 >= ${MAX_RENDER_ATTEMPTS} THEN 'failed'::outbox_status
              ELSE 'pending'::outbox_status
            END,
            locked_at = NULL,
            last_error = COALESCE(last_error, 'Worker lock expired'),
            updated_at = COALESCE(${explicitNow}::timestamptz, date_trunc('milliseconds', now()))
        WHERE type = 'pdf.render'
          AND payload->>'kind' IN ('statement_pdf', 'settlement')
          AND status = 'processing'
          AND locked_at < COALESCE(${staleCutoff}::timestamptz, now() - interval '5 minutes')
      `;

      return tx.$queryRaw<ClaimedRenderRow[]>`
        WITH claimed AS (
          SELECT id
          FROM outbox
          WHERE status = 'pending'
            AND type = 'pdf.render'
            AND payload->>'kind' IN ('statement_pdf', 'settlement')
            AND next_attempt_at <= COALESCE(${explicitNow}::timestamptz, now())
            -- a suspended org's render stays pending (file placeholder intact) and runs after reactivation
            AND (org_id IS NULL OR EXISTS (
              SELECT 1 FROM organizations org WHERE org.id = outbox.org_id AND org.status = 'active'
            ))
          ORDER BY created_at ASC
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE outbox o
        SET status = 'processing',
            locked_at = COALESCE(${explicitNow}::timestamptz, date_trunc('milliseconds', now())),
            updated_at = COALESCE(${explicitNow}::timestamptz, date_trunc('milliseconds', now()))
        FROM claimed
        WHERE o.id = claimed.id
        RETURNING
          o.id,
          o.org_id AS "orgId",
          o.type,
          o.payload,
          o.status::text AS "status",
          o.attempts,
          o.locked_at AS "lockedAt",
          o.created_at AS "createdAt"
      `;
    },
  );

  const stats: RenderStatementsStats = {
    claimed: claimed.length,
    rendered: 0,
    skipped: 0,
    failed: 0,
  };

  if (claimed.length === 0) {
    return stats;
  }

  let browser: Browser | null = null;

  try {
    for (const row of claimed) {
      try {
        const parsed = statementRenderPayloadSchema.safeParse(row.payload);
        if (!parsed.success || !row.orgId) {
          ctx.logger.warn({ outboxId: row.id }, 'Invalid statement pdf.render payload; skipping');
          if (await markDoneCas(ctx.prisma, row, ctx.logger)) {
            stats.skipped++;
          }
          continue;
        }

        const orgId = row.orgId;
        const jobPayload = parsed.data;

        const prepared = await ctx.prisma.$tx(
          { orgId, userId: WORKER_SYSTEM_USER_ID, role: null },
          async (tx) => {
            const org = await tx.organization.findFirst({
              where: { id: orgId },
              select: { name: true, status: true },
            });
            if (!org) {
              return { skip: true as const };
            }
            if (org.status !== 'active') {
              // suspended after the claim: put the row back instead of finishing it (see claim query)
              return { defer: true as const };
            }

            const file = await tx.file.findFirst({
              where: { id: jobPayload.fileId, orgId, deletedAt: null },
              select: { id: true, publicId: true, kind: true, uploadedBy: true },
            });
            if (!file) {
              return { skip: true as const };
            }

            let notifyUserId = file.uploadedBy;
            if (!notifyUserId) {
              const landlord = await tx.membership.findFirst({
                where: { orgId, role: 'landlord', status: 'active' },
                select: { userId: true },
              });
              notifyUserId = landlord?.userId ?? null;
            }

            if (jobPayload.kind === 'settlement') {
              const lease = await tx.lease.findFirst({
                where: { id: jobPayload.leaseId, orgId },
                select: {
                  settlementJson: true,
                  endDate: true,
                  unit: { select: { label: true, building: { select: { name: true } } } },
                  tenants: {
                    orderBy: { isPrimary: 'desc' },
                    take: 1,
                    select: { membership: { select: { user: { select: { fullName: true } } } } },
                  },
                },
              });
              const stored = parseStoredSettlement(lease?.settlementJson);
              if (!lease || !stored) {
                return { skip: true as const };
              }
              // Settlements stored before review 1 lack the split: same rule as the API (never negative).
              const held = Math.max(stored.depositHeldPoisha, 0);
              const applied =
                stored.depositAppliedPoisha ?? Math.max(0, Math.min(held, stored.totalDuesPoisha));
              const refunded = stored.depositRefundedPoisha ?? held - applied;
              const creditRefunded =
                stored.creditRefundedPoisha ?? Math.max(stored.refundPoisha - refunded, 0);
              const html = renderSettlementHtml({
                orgName: org.name,
                buildingName: lease.unit.building.name,
                unitLabel: lease.unit.label,
                tenantName: lease.tenants[0]?.membership?.user?.fullName ?? 'Tenant',
                moveOutDate: stored.moveOutDate,
                generatedAt: todayStr,
                finalBill: stored.finalBill,
                unpaidBills: stored.unpaidBills,
                totalDuesPoisha: stored.totalDuesPoisha,
                depositHeldPoisha: stored.depositHeldPoisha,
                creditPoisha: stored.creditPoisha,
                depositAppliedPoisha: applied,
                depositRefundedPoisha: refunded,
                creditRefundedPoisha: creditRefunded,
                settlementPoisha: stored.settlementPoisha,
                refundPoisha: stored.refundPoisha,
                amountOwedPoisha: stored.amountOwedPoisha,
                outcome: stored.outcome,
              });
              return { skip: false as const, file, notifyUserId, html };
            }

            if ('buildingId' in jobPayload) {
              const periodMonthDate = new Date(`${jobPayload.month}-01T00:00:00.000Z`);
              const building = await tx.building.findFirst({
                where: { id: jobPayload.buildingId, orgId },
                select: {
                  id: true,
                  name: true,
                  address: true,
                  units: {
                    where: { archivedAt: null },
                    orderBy: [{ floor: 'asc' }, { label: 'asc' }],
                    select: {
                      id: true,
                      label: true,
                      leases: {
                        where: { status: { in: ['active', 'notice', 'pending'] } },
                        take: 1,
                        select: {
                          tenants: {
                            orderBy: { isPrimary: 'desc' },
                            take: 1,
                            select: {
                              membership: {
                                select: { user: { select: { fullName: true } } },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              });

              if (!building) {
                return { skip: true as const };
              }

              const bills = await tx.bill.findMany({
                where: {
                  orgId,
                  periodMonth: periodMonthDate,
                  status: { in: ['issued', 'partially_paid', 'paid'] },
                  lease: { unit: { buildingId: building.id } },
                },
                select: {
                  status: true,
                  totalPoisha: true,
                  paidPoisha: true,
                  lease: {
                    select: {
                      unitId: true,
                      unit: { select: { label: true } },
                      tenants: {
                        orderBy: { isPrimary: 'desc' },
                        take: 1,
                        select: {
                          membership: {
                            select: { user: { select: { fullName: true } } },
                          },
                        },
                      },
                    },
                  },
                },
              });

              const rowByUnitId = new Map<string, BuildingStatementUnitRow>();
              for (const u of building.units) {
                const liveTenant = u.leases[0]?.tenants[0]?.membership?.user?.fullName ?? 'Vacant';
                rowByUnitId.set(u.id, {
                  unitLabel: u.label,
                  tenantName: liveTenant,
                  billedPoisha: 0,
                  collectedPoisha: 0,
                  outstandingPoisha: 0,
                  billStatus: 'No bill',
                });
              }

              const seenBillUnits = new Set<string>();
              for (const b of bills) {
                const billed = Number(b.totalPoisha);
                const collected = Number(b.paidPoisha);
                const outstanding = Math.max(0, billed - collected);
                const existing = rowByUnitId.get(b.lease.unitId);
                const tenantName = b.lease.tenants[0]?.membership?.user?.fullName ?? 'Tenant';
                if (existing) {
                  // Two bills in one month (mid-month lease change): add the money, list every tenant and status.
                  const hadBill = seenBillUnits.has(b.lease.unitId);
                  existing.tenantName = hadBill ? joinUnique(existing.tenantName, tenantName) : tenantName;
                  existing.billedPoisha += billed;
                  existing.collectedPoisha += collected;
                  existing.outstandingPoisha += outstanding;
                  existing.billStatus = hadBill ? joinUnique(existing.billStatus, b.status) : b.status;
                  seenBillUnits.add(b.lease.unitId);
                } else {
                  rowByUnitId.set(b.lease.unitId, {
                    unitLabel: b.lease.unit.label,
                    tenantName,
                    billedPoisha: billed,
                    collectedPoisha: collected,
                    outstandingPoisha: outstanding,
                    billStatus: b.status,
                  });
                  seenBillUnits.add(b.lease.unitId);
                }
              }

              const statementRows = [...rowByUnitId.values()];
              const totals = statementRows.reduce(
                (acc, r) => ({
                  billedPoisha: acc.billedPoisha + r.billedPoisha,
                  collectedPoisha: acc.collectedPoisha + r.collectedPoisha,
                  outstandingPoisha: acc.outstandingPoisha + r.outstandingPoisha,
                }),
                { billedPoisha: 0, collectedPoisha: 0, outstandingPoisha: 0 },
              );

              const html = renderBuildingStatementHtml({
                orgName: org.name,
                buildingName: building.name,
                buildingAddress: building.address,
                month: jobPayload.month,
                generatedAt: todayStr,
                rows: statementRows,
                totals,
              });

              return { skip: false as const, file, notifyUserId, html };
            }

            const fromDate = new Date(`${jobPayload.from}T00:00:00.000Z`);
            const toDate = new Date(`${jobPayload.to}T00:00:00.000Z`);
            const fromMonth = new Date(`${jobPayload.from.slice(0, 7)}-01T00:00:00.000Z`);
            const toMonth = new Date(`${jobPayload.to.slice(0, 7)}-01T00:00:00.000Z`);

            const lease = await tx.lease.findFirst({
              where: { id: jobPayload.leaseId, orgId },
              select: {
                id: true,
                unit: {
                  select: {
                    label: true,
                    building: { select: { name: true } },
                  },
                },
                tenants: {
                  orderBy: { isPrimary: 'desc' },
                  take: 1,
                  select: {
                    membership: {
                      select: { user: { select: { fullName: true } } },
                    },
                  },
                },
              },
            });

            if (!lease) {
              return { skip: true as const };
            }

            const [bills, payments] = await Promise.all([
              tx.bill.findMany({
                where: {
                  orgId,
                  leaseId: lease.id,
                  periodMonth: { gte: fromMonth, lte: toMonth },
                  status: { not: 'draft' },
                },
                orderBy: { periodMonth: 'asc' },
                select: {
                  periodMonth: true,
                  dueDate: true,
                  status: true,
                  totalPoisha: true,
                  paidPoisha: true,
                },
              }),
              tx.payment.findMany({
                where: {
                  orgId,
                  leaseId: lease.id,
                  paidOn: { gte: fromDate, lte: toDate },
                  status: 'confirmed',
                },
                orderBy: { paidOn: 'asc' },
                select: {
                  paidOn: true,
                  method: true,
                  reference: true,
                  status: true,
                  amountPoisha: true,
                },
              }),
            ]);

            let totalBilled = 0;
            let totalOutstanding = 0;
            const billRows = bills.map((b) => {
              const total = Number(b.totalPoisha);
              const paid = Number(b.paidPoisha);
              const balance = b.status === 'void' ? 0 : Math.max(0, total - paid);
              if (b.status !== 'void') {
                totalBilled += total;
                totalOutstanding += balance;
              }
              return {
                periodMonth: b.periodMonth.toISOString().slice(0, 7),
                dueDate: b.dueDate.toISOString().slice(0, 10),
                status: b.status,
                totalPoisha: total,
                paidPoisha: paid,
                balancePoisha: balance,
              };
            });

            let totalPaid = 0;
            const paymentRows = payments.map((p) => {
              const amount = Number(p.amountPoisha);
              totalPaid += amount;
              return {
                paidOn: p.paidOn.toISOString().slice(0, 10),
                method: p.method,
                reference: p.reference,
                status: p.status,
                amountPoisha: amount,
              };
            });

            const html = renderLeaseStatementHtml({
              orgName: org.name,
              buildingName: lease.unit.building.name,
              unitLabel: lease.unit.label,
              tenantName: lease.tenants[0]?.membership?.user?.fullName ?? 'Tenant',
              from: jobPayload.from,
              to: jobPayload.to,
              generatedAt: todayStr,
              bills: billRows,
              payments: paymentRows,
              totals: {
                billedPoisha: totalBilled,
                paidPoisha: totalPaid,
                outstandingPoisha: totalOutstanding,
              },
            });

            return { skip: false as const, file, notifyUserId, html };
          },
        );

        if ('defer' in prepared) {
          if (await releaseCas(ctx.prisma, row, ctx.logger)) {
            stats.skipped++;
          }
          continue;
        }

        if (prepared.skip) {
          if (await markDoneCas(ctx.prisma, row, ctx.logger)) {
            stats.skipped++;
          }
          continue;
        }

        let pdfBuffer: Buffer;
        if (deps?.renderPdf) {
          pdfBuffer = await deps.renderPdf(prepared.html);
        } else {
          if (!browser) {
            browser = await puppeteer.launch({
              headless: true,
              args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
            });
          }
          pdfBuffer = await pdfService.renderHtmlToPdf(prepared.html, browser);
        }

        const sha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');

        await storage.save({
          buffer: pdfBuffer,
          mime: 'application/pdf',
          publicId: prepared.file.publicId,
          fileId: prepared.file.id,
          resourceType: 'raw',
        });

        await ctx.prisma.$tx({ orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
          await tx.file.updateMany({
            where: { id: prepared.file.id, orgId, deletedAt: null },
            data: {
              sizeBytes: pdfBuffer.length,
              sha256,
              mime: 'application/pdf',
              format: 'pdf',
              resourceType: 'raw',
            },
          });
        });

        const markedDone = await markDoneCas(ctx.prisma, row, ctx.logger);
        if (!markedDone) {
          continue;
        }

        stats.rendered++;

        if (emitter && prepared.notifyUserId) {
          try {
            emitter.to(rooms.user(prepared.notifyUserId)).emit('file:ready', {
              fileId: prepared.file.id,
              kind: prepared.file.kind,
            });
          } catch (emitErr) {
            ctx.logger.warn(
              { outboxId: row.id, fileId: prepared.file.id, errMessage: sanitizeError(emitErr) },
              'file:ready emit failed; continuing',
            );
          }
        }
      } catch (err) {
        stats.failed++;
        const nextAttempts = row.attempts + 1;
        const exhausted = nextAttempts >= MAX_RENDER_ATTEMPTS;
        const retryAt = new Date(now.getTime() + getBackoffSeconds(nextAttempts) * 1000);
        const errorText = sanitizeError(err);

        ctx.logger.error(
          { outboxId: row.id, orgId: row.orgId, err: errorText, attempt: nextAttempts },
          'Failed to render statement PDF',
        );

        await ctx.prisma
          .$tx({ orgId: null, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
            await tx.outboxMessage.updateMany({
              where: lockWhere(row),
              data: {
                attempts: nextAttempts,
                status: exhausted ? 'failed' : 'pending',
                nextAttemptAt: exhausted ? now : retryAt,
                lockedAt: null,
                lastError: errorText,
              },
            });
          })
          .catch((updateErr) => {
            ctx.logger.error(
              { outboxId: row.id, err: sanitizeError(updateErr) },
              'Failed to update retry state',
            );
          });

        if (exhausted) {
          // Permanent failure: soft-delete the 0-byte placeholder so GET /files/:id/url answers 404 (the web shows
          // "render failed") instead of 202 "rendering" forever.
          const failedFileId = (row.payload as { fileId?: unknown } | null)?.fileId;
          if (row.orgId && typeof failedFileId === 'string') {
            await ctx.prisma
              .$tx({ orgId: row.orgId, userId: WORKER_SYSTEM_USER_ID, role: null }, async (tx) => {
                await tx.file.updateMany({
                  where: { id: failedFileId, orgId: row.orgId!, deletedAt: null, sizeBytes: 0 },
                  data: { deletedAt: now },
                });
              })
              .catch((delErr) => {
                ctx.logger.error(
                  { outboxId: row.id, fileId: failedFileId, err: sanitizeError(delErr) },
                  'Failed to retire placeholder file after exhausted render',
                );
              });
          }
        }
      }
    }
  } finally {
    if (browser) {
      await browser.close();
    }
  }

  return stats;
}

export const renderStatementsJob: Job = {
  name: 'renderStatements',
  schedule: '* * * * *',
  ttlMs: 120_000,
  run: async (ctx) => {
    await withJobLock(ctx.redis, renderStatementsJob.name, renderStatementsJob.ttlMs, async () => {
      const stats = await runRenderStatements(ctx);
      if (stats.claimed > 0) {
        ctx.logger.info(stats, 'renderStatements job processed batch');
      }
    });
  },
};
