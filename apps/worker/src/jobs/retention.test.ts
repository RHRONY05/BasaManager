import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import type { Db } from '@bm/api/config/db';
import type { RedisClient } from '@bm/api/config/redis';
import { storage } from '@bm/api/config/storage/index';
import { runRetention, subtractCalendarDays } from './retention.js';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const DOC_1_ID = '22222222-2222-4222-8222-222222222222';
const DOC_2_ID = '33333333-3333-4333-8333-333333333333';
const FILE_1_ID = '44444444-4444-4444-8444-444444444444';
const FILE_2_ID = '55555555-5555-4555-8555-555555555555';
const TOMBSTONE_FILE_ID = '66666666-6666-4666-8666-666666666666';

describe('retention job (documents part)', () => {
  const mockTx = {
    document: { findMany: vi.fn(), findFirst: vi.fn(), delete: vi.fn() },
    file: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    outboxMessage: { deleteMany: vi.fn() },
    session: { deleteMany: vi.fn() },
    authToken: { deleteMany: vi.fn() },
    jobRun: { create: vi.fn() },
    $queryRaw: vi.fn(),
  };

  // Partial mock supplies only the $tx method required by runRetention.
  const mockPrisma = {
    $tx: vi.fn().mockImplementation((_ctx, fn: (tx: typeof mockTx) => unknown) => fn(mockTx)),
  } as unknown as Db;

  // Partial mock satisfies unused Redis property in JobContext for runRetention.
  const mockRedis = {} as unknown as RedisClient;

  const mockLogger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger;

  beforeEach(() => {
    vi.clearAllMocks();
    mockTx.outboxMessage.deleteMany.mockResolvedValue({ count: 0 });
    mockTx.session.deleteMany.mockResolvedValue({ count: 0 });
    mockTx.authToken.deleteMany.mockResolvedValue({ count: 0 });
  });

  const noOrphans = { orphanFilesDeleted: 0, outboxRowsDeleted: 0, sessionsDeleted: 0, authTokensDeleted: 0 };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes Dhaka cutoff date 365 days prior', () => {
    expect(subtractCalendarDays('2026-12-05', 365)).toBe('2025-12-05');
    expect(subtractCalendarDays('2025-03-01', 365)).toBe('2024-03-01');
  });

  it('deletes expired lease documents, retries tombstoned object deletes, and logs job_runs', async () => {
    const fixedNow = new Date('2026-12-05T10:00:00+06:00');
    const deleteSpy = vi.spyOn(storage, 'delete').mockResolvedValue(undefined);

    mockTx.document.findMany.mockResolvedValue([{ id: DOC_1_ID, orgId: ORG_ID, fileId: FILE_1_ID }]);
    mockTx.$queryRaw.mockResolvedValue([{ id: DOC_1_ID }]);
    mockTx.document.findFirst.mockResolvedValue({
      id: DOC_1_ID,
      fileId: FILE_1_ID,
      file: { publicId: `basamanager/test/org/${ORG_ID}/document/${FILE_1_ID}`, resourceType: 'raw' },
    });
    mockTx.file.findMany.mockResolvedValueOnce([]); // no orphan uploads in this run
    mockTx.file.findMany.mockResolvedValue([
      {
        id: TOMBSTONE_FILE_ID,
        orgId: ORG_ID,
        publicId: `basamanager/test/org/${ORG_ID}/document/${TOMBSTONE_FILE_ID}`,
        resourceType: 'image',
      },
    ]);

    const result = await runRetention({
      prisma: mockPrisma,
      redis: mockRedis,
      logger: mockLogger,
      now: () => fixedNow,
    });

    expect(result).toEqual({ documentsDeleted: 1, ...noOrphans });
    expect(mockTx.document.delete).toHaveBeenCalledWith({ where: { id: DOC_1_ID } });
    expect(mockTx.file.update).toHaveBeenCalledWith({
      where: { id: FILE_1_ID },
      data: { deletedAt: fixedNow },
    });
    expect(mockTx.file.deleteMany).toHaveBeenCalledWith({ where: { id: FILE_1_ID, orgId: ORG_ID } });
    expect(deleteSpy).toHaveBeenCalledWith(`basamanager/test/org/${ORG_ID}/document/${FILE_1_ID}`, 'raw');
    expect(deleteSpy).toHaveBeenCalledWith(
      `basamanager/test/org/${ORG_ID}/document/${TOMBSTONE_FILE_ID}`,
      'image',
    );
    expect(mockTx.file.updateMany).toHaveBeenCalledWith({
      where: { id: TOMBSTONE_FILE_ID, orgId: ORG_ID, objectDeletedAt: null },
      data: { objectDeletedAt: fixedNow },
    });
    expect(mockTx.jobRun.create).toHaveBeenCalledWith({
      data: {
        job: 'retention',
        status: 'ok',
        finishedAt: fixedNow,
        details: {
          cutoffDateStr: '2025-12-05',
          candidateDocuments: 1,
          documentsDeleted: 1,
          ...noOrphans,
          objectsRetried: 1,
          objectRetryFailed: 0,
        },
      },
    });
  });

  it('keeps tombstoned file row for future retry when storage.delete throws and stays idempotent', async () => {
    const fixedNow = new Date('2026-12-05T10:00:00+06:00');
    vi.spyOn(storage, 'delete').mockRejectedValue(new Error('S3/Cloudinary unavailable'));

    mockTx.document.findMany.mockResolvedValue([{ id: DOC_2_ID, orgId: ORG_ID, fileId: FILE_2_ID }]);
    mockTx.$queryRaw.mockResolvedValue([{ id: DOC_2_ID }]);
    mockTx.document.findFirst.mockResolvedValue({
      id: DOC_2_ID,
      fileId: FILE_2_ID,
      file: { publicId: `basamanager/test/org/${ORG_ID}/document/${FILE_2_ID}`, resourceType: 'raw' },
    });
    mockTx.file.findMany.mockResolvedValueOnce([]); // no orphan uploads in this run
    mockTx.file.findMany.mockResolvedValue([
      {
        id: FILE_2_ID,
        orgId: ORG_ID,
        publicId: `basamanager/test/org/${ORG_ID}/document/${FILE_2_ID}`,
        resourceType: 'raw',
      },
    ]);

    const first = await runRetention({
      prisma: mockPrisma,
      redis: mockRedis,
      logger: mockLogger,
      now: () => fixedNow,
    });

    expect(first).toEqual({ documentsDeleted: 0, ...noOrphans });
    expect(mockTx.file.deleteMany).not.toHaveBeenCalled();
    expect(mockTx.file.updateMany).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalled();
    expect(mockTx.jobRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        job: 'retention',
        status: 'ok',
        details: expect.objectContaining({
          documentsDeleted: 0,
          objectRetryFailed: 1,
        }),
      }),
    });
  });
  it('uses the Dhaka date for the 365-day cutoff on a UTC evening (2026-12-05T19:00Z is 2026-12-06 in Dhaka)', async () => {
    const fixedNow = new Date('2026-12-05T19:00:00Z');
    vi.spyOn(storage, 'delete').mockResolvedValue(undefined);
    mockTx.document.findMany.mockResolvedValue([]);
    mockTx.file.findMany.mockResolvedValue([]);

    await runRetention({ prisma: mockPrisma, redis: mockRedis, logger: mockLogger, now: () => fixedNow });

    const where = mockTx.document.findMany.mock.calls[0]![0].where as {
      lease: { endDate: { lt: Date } };
    };
    const cutoff = where.lease.endDate.lt;
    expect(cutoff.toISOString()).toBe('2025-12-06T00:00:00.000Z');
    // Lease ended more than 365 days ago by Dhaka date: deleted. Ended exactly 365 days ago: kept.
    expect(new Date('2025-12-05T00:00:00.000Z') < cutoff).toBe(true);
    expect(new Date('2025-12-06T00:00:00.000Z') < cutoff).toBe(false);
  });

  it('retry batch is oldest-first, active orgs only, and hard-deletes document-kind rows', async () => {
    const fixedNow = new Date('2026-12-05T10:00:00+06:00');
    vi.spyOn(storage, 'delete').mockResolvedValue(undefined);
    mockTx.document.findMany.mockResolvedValue([]);
    mockTx.file.findMany.mockResolvedValueOnce([]); // no orphan uploads in this run
    mockTx.file.findMany.mockResolvedValue([
      {
        id: TOMBSTONE_FILE_ID,
        orgId: ORG_ID,
        kind: 'document',
        publicId: `basamanager/test/org/${ORG_ID}/document/${TOMBSTONE_FILE_ID}`,
        resourceType: 'raw',
      },
    ]);

    await runRetention({ prisma: mockPrisma, redis: mockRedis, logger: mockLogger, now: () => fixedNow });

    expect(mockTx.file.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ org: { status: 'active' } }),
        orderBy: { deletedAt: 'asc' },
      }),
    );
    expect(mockTx.file.deleteMany).toHaveBeenCalledWith({ where: { id: TOMBSTONE_FILE_ID, orgId: ORG_ID } });
    expect(mockTx.file.updateMany).not.toHaveBeenCalled();
  });
});
