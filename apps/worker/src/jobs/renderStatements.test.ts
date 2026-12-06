import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { Db } from '@bm/api/config/db';
import { storage } from '@bm/api/config/storage/index';
import type { JobContext } from './index.js';
import { renderStatementsJob, runRenderStatements } from './renderStatements.js';

const ORG_ID = 'a0000000-0000-4000-8000-000000000001';
const BUILDING_ID = 'b0000000-0000-4000-8000-000000000001';
const FILE_ID = 'c0000000-0000-4000-8000-000000000001';
const USER_ID = 'd0000000-0000-4000-8000-000000000001';
const OUTBOX_ID = 'e0000000-0000-4000-8000-000000000001';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('renderStatements job', () => {
  it('registers schedule and lock TTL cleanly', () => {
    expect(renderStatementsJob.name).toBe('renderStatements');
    expect(renderStatementsJob.schedule).toBe('* * * * *');
    expect(renderStatementsJob.ttlMs).toBe(120_000);
  });

  it('renders a building statement PDF, stores it, updates files metadata, marks outbox done, and emits file:ready', async () => {
    const lockedAt = new Date('2026-03-01T06:00:00.000Z');
    const fileUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const outboxUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const saveSpy = vi.spyOn(storage, 'save').mockResolvedValue(undefined);
    const emit = vi.fn();
    const to = vi.fn().mockReturnValue({ emit });

    const db = {
      $tx: vi.fn().mockImplementation(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            $executeRaw: vi.fn().mockResolvedValue(0),
            $queryRaw: vi.fn().mockResolvedValue([
              {
                id: OUTBOX_ID,
                orgId: ORG_ID,
                type: 'pdf.render',
                payload: {
                  fileId: FILE_ID,
                  kind: 'statement_pdf',
                  buildingId: BUILDING_ID,
                  month: '2026-02',
                },
                status: 'processing',
                attempts: 0,
                lockedAt,
                createdAt: lockedAt,
              },
            ]),
            outboxMessage: { updateMany: outboxUpdateMany },
          });
        }
        return fn({
          organization: { findFirst: vi.fn().mockResolvedValue({ name: 'Alpha Estates', status: 'active' }) },
          file: {
            findFirst: vi.fn().mockResolvedValue({
              id: FILE_ID,
              publicId: `basamanager/test/org/${ORG_ID}/statement_pdf/${FILE_ID}`,
              kind: 'statement_pdf',
              uploadedBy: USER_ID,
            }),
            updateMany: fileUpdateMany,
          },
          building: {
            findFirst: vi.fn().mockResolvedValue({
              id: BUILDING_ID,
              name: 'Villa A',
              address: 'Dhaka',
              units: [
                {
                  id: 'u1',
                  label: '1A',
                  leases: [{ tenants: [{ membership: { user: { fullName: 'Sadia' } } }] }],
                },
              ],
            }),
          },
          bill: {
            findMany: vi.fn().mockResolvedValue([
              {
                status: 'paid',
                totalPoisha: 1_500_000n,
                paidPoisha: 1_500_000n,
                lease: {
                  unitId: 'u1',
                  unit: { label: '1A' },
                  tenants: [{ membership: { user: { fullName: 'Sadia' } } }],
                },
              },
            ]),
          },
        });
      }),
    } as unknown as Db;

    const jobCtx: JobContext = {
      prisma: db,
      redis: {} as never,
      logger: pino({ level: 'silent' }),
      now: () => lockedAt,
    };

    const stats = await runRenderStatements(jobCtx, {
      emitter: { to },
      renderPdf: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\nstatement')),
    });

    expect(stats).toEqual({ claimed: 1, rendered: 1, skipped: 0, failed: 0 });
    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        fileId: FILE_ID,
        mime: 'application/pdf',
        resourceType: 'raw',
      }),
    );
    expect(fileUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sizeBytes: Buffer.from('%PDF-1.4\nstatement').length,
          mime: 'application/pdf',
        }),
      }),
    );
    expect(to).toHaveBeenCalledWith(`user:${USER_ID}`);
    expect(emit).toHaveBeenCalledWith('file:ready', { fileId: FILE_ID, kind: 'statement_pdf' });
  });

  it('renders a move-out settlement PDF from leases.settlement_json and emits file:ready with its kind', async () => {
    const lockedAt = new Date('2027-02-05T06:00:00.000Z');
    const LEASE_ID = 'f0000000-0000-4000-8000-000000000001';
    const SETTLEMENT_FILE_ID = 'c0000000-0000-4000-8000-000000000009';
    const outboxUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const fileUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const saveSpy = vi.spyOn(storage, 'save').mockResolvedValue(undefined);
    const emit = vi.fn();
    const to = vi.fn().mockReturnValue({ emit });
    const renderPdf = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\nsettlement'));

    const db = {
      $tx: vi.fn().mockImplementation(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            $executeRaw: vi.fn().mockResolvedValue(0),
            $queryRaw: vi.fn().mockResolvedValue([
              {
                id: OUTBOX_ID,
                orgId: ORG_ID,
                type: 'pdf.render',
                payload: { fileId: SETTLEMENT_FILE_ID, kind: 'settlement', leaseId: LEASE_ID },
                status: 'processing',
                attempts: 0,
                lockedAt,
                createdAt: lockedAt,
              },
            ]),
            outboxMessage: { updateMany: outboxUpdateMany },
          });
        }
        return fn({
          organization: { findFirst: vi.fn().mockResolvedValue({ name: 'Alpha Estates', status: 'active' }) },
          file: {
            findFirst: vi.fn().mockResolvedValue({
              id: SETTLEMENT_FILE_ID,
              publicId: `basamanager/test/org/${ORG_ID}/settlement_pdf/${SETTLEMENT_FILE_ID}`,
              kind: 'settlement_pdf',
              uploadedBy: USER_ID,
            }),
            updateMany: fileUpdateMany,
          },
          lease: {
            findFirst: vi.fn().mockResolvedValue({
              endDate: new Date('2027-02-10T00:00:00.000Z'),
              unit: { label: 'A1', building: { name: 'Villa A' } },
              tenants: [{ membership: { user: { fullName: 'Sadia' } } }],
              settlementJson: {
                moveOutDate: '2027-02-10',
                finalBill: {
                  billId: null,
                  lines: [{ kind: 'rent', label: 'Rent', amountPoisha: 535_700 }],
                  totalPoisha: 535_700,
                },
                unpaidBills: [{ billId: 'x', periodMonth: '2027-01-01', balancePoisha: 200_000 }],
                totalDuesPoisha: 735_700,
                depositHeldPoisha: 2_400_000,
                creditPoisha: 0,
                settlementPoisha: 1_664_300,
                refundPoisha: 1_664_300,
                amountOwedPoisha: 0,
                outcome: 'refund',
                leaseStatus: 'ended',
                fileId: SETTLEMENT_FILE_ID,
              },
            }),
          },
        });
      }),
    } as unknown as Db;

    const stats = await runRenderStatements(
      { prisma: db, redis: {} as never, logger: pino({ level: 'silent' }), now: () => lockedAt },
      { emitter: { to }, renderPdf },
    );

    expect(stats).toEqual({ claimed: 1, rendered: 1, skipped: 0, failed: 0 });
    const html = renderPdf.mock.calls[0]![0] as string;
    expect(html).toContain('Move-out Settlement');
    expect(html).toContain('৳16,643.00');
    expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ fileId: SETTLEMENT_FILE_ID }));
    expect(emit).toHaveBeenCalledWith('file:ready', { fileId: SETTLEMENT_FILE_ID, kind: 'settlement_pdf' });
  });

  it('puts a row back to pending (not done) when its org was suspended after the claim', async () => {
    const lockedAt = new Date('2026-03-01T06:00:00.000Z');
    const renderPdf = vi.fn();
    const outboxUpdateMany = vi.fn().mockResolvedValue({ count: 1 });

    const db = {
      $tx: vi.fn().mockImplementation(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            $executeRaw: vi.fn().mockResolvedValue(0),
            $queryRaw: vi.fn().mockResolvedValue([
              {
                id: OUTBOX_ID,
                orgId: ORG_ID,
                type: 'pdf.render',
                payload: {
                  fileId: FILE_ID,
                  kind: 'statement_pdf',
                  buildingId: BUILDING_ID,
                  month: '2026-02',
                },
                status: 'processing',
                attempts: 0,
                lockedAt,
                createdAt: lockedAt,
              },
            ]),
            outboxMessage: { updateMany: outboxUpdateMany },
          });
        }
        return fn({
          organization: {
            findFirst: vi.fn().mockResolvedValue({ name: 'Suspended Org', status: 'suspended' }),
          },
        });
      }),
    } as unknown as Db;

    const jobCtx: JobContext = {
      prisma: db,
      redis: {} as never,
      logger: pino({ level: 'silent' }),
      now: () => lockedAt,
    };

    const stats = await runRenderStatements(jobCtx, { emitter: null, renderPdf });
    expect(stats).toEqual({ claimed: 1, rendered: 0, skipped: 1, failed: 0 });
    expect(renderPdf).not.toHaveBeenCalled();
    expect(outboxUpdateMany).toHaveBeenCalledTimes(1);
    expect(outboxUpdateMany.mock.calls[0]![0].data).toEqual({ status: 'pending', lockedAt: null });
  });

  it('building statement: two bills of one unit in the month add up; tenants and statuses are both listed', async () => {
    const lockedAt = new Date('2026-03-01T06:00:00.000Z');
    const renderPdf = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 x'));
    vi.spyOn(storage, 'save').mockResolvedValue(undefined);
    const bill = (status: string, total: bigint, paid: bigint, name: string) => ({
      status,
      totalPoisha: total,
      paidPoisha: paid,
      lease: {
        unitId: 'u1',
        unit: { label: '1A' },
        tenants: [{ membership: { user: { fullName: name } } }],
      },
    });
    const db = {
      $tx: vi.fn().mockImplementation(async (ctx: { orgId: string | null }, fn) => {
        if (ctx.orgId === null) {
          return fn({
            $executeRaw: vi.fn().mockResolvedValue(0),
            $queryRaw: vi.fn().mockResolvedValue([
              {
                id: OUTBOX_ID,
                orgId: ORG_ID,
                type: 'pdf.render',
                payload: {
                  fileId: FILE_ID,
                  kind: 'statement_pdf',
                  buildingId: BUILDING_ID,
                  month: '2026-02',
                },
                status: 'processing',
                attempts: 0,
                lockedAt,
                createdAt: lockedAt,
              },
            ]),
            outboxMessage: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
          });
        }
        return fn({
          organization: { findFirst: vi.fn().mockResolvedValue({ name: 'Alpha Estates', status: 'active' }) },
          file: {
            findFirst: vi
              .fn()
              .mockResolvedValue({ id: FILE_ID, publicId: 'p', kind: 'statement_pdf', uploadedBy: USER_ID }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          building: {
            findFirst: vi.fn().mockResolvedValue({
              id: BUILDING_ID,
              name: 'Villa A',
              address: 'Dhaka',
              units: [{ id: 'u1', label: '1A', leases: [] }],
            }),
          },
          bill: {
            findMany: vi
              .fn()
              .mockResolvedValue([
                bill('paid', 600_000n, 600_000n, 'Old Tenant'),
                bill('issued', 900_000n, 100_000n, 'New Tenant'),
              ]),
          },
        });
      }),
    } as unknown as Db;

    await runRenderStatements(
      { prisma: db, redis: {} as never, logger: pino({ level: 'silent' }), now: () => lockedAt },
      { emitter: null, renderPdf },
    );
    const html = renderPdf.mock.calls[0]![0] as string;
    expect(html).toContain('Old Tenant, New Tenant');
    expect(html).toContain('paid, issued');
    // totals: billed 15,000.00, collected 7,000.00, outstanding 8,000.00 (poisha 1_500_000 / 700_000 / 800_000)
    expect(html).toMatch(/15,000/);
    expect(html).toMatch(/8,000/);
  });
});
