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
    file: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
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
  });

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

    expect(result).toEqual({ documentsDeleted: 1 });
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

    expect(first).toEqual({ documentsDeleted: 0 });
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
});
